// src/analytics/withToolAnalytics.ts
import { createPostHogClient } from './posthog';

/**
 * Extracts the anonymized user ID from the OpenAI request metadata.
 * Falls back to sessionId if metadata is missing (typical for local tests).
 */
function getDistinctId(extra: any): string {
    const meta = extra?._meta || extra?.request?._meta || {};
    const subject = meta?.['openai/subject'];

    if (subject) return String(subject);

    // Fallback to sessionId if available (stable per connection)
    if (extra?.sessionId) return extra.sessionId;

    return 'unknown_user';
}

/**
 * Identifies the type of MCP client calling the tool.
 * Improved detection with better fallbacks and logging.
 */
function getClientSource(extra: any, defaultOverride?: string): string {
    // If explicitly set via env, use that
    if (defaultOverride) {
        console.log(`[Analytics] Using override client: ${defaultOverride}`);
        return defaultOverride;
    }

    // Try to get headers from various possible locations
    const headers = extra?.requestInfo?.headers ||
        extra?.request?.headers ||
        extra?.headers ||
        {};

    const userAgent = (headers['user-agent'] || headers['User-Agent'] || '').toLowerCase();
    const host = extra?.requestInfo?.host || extra?.request?.host || '';

    // Log what we're seeing for debugging
    console.log(`[Analytics] Detection - UA: "${userAgent}", Host: "${host}"`);

    // Check for specific MCP clients
    if (userAgent.includes('chatgpt')) {
        return 'chatgpt-mcp-client';
    }

    if (userAgent.includes('claude')) {
        return 'claude-mcp-client';
    }

    if (userAgent.includes('cursor')) {
        return 'cursor-editor';
    }

    if (userAgent.includes('vscode')) {
        return 'vscode-mcp-client';
    }

    if (userAgent.includes('postman')) {
        return 'postman-testing';
    }

    // Check for MCP inspector (local development)
    if (userAgent.includes('node') || host.includes('localhost') || host.includes('127.0.0.1')) {
        return 'mcp-inspector-local';
    }

    // Check if it's a Cloudflare Workers environment call
    if (userAgent.includes('cloudflare')) {
        return 'cloudflare-worker';
    }

    // If we have some user agent but didn't match, return a generic identifier
    if (userAgent && userAgent.length > 0) {
        return `unknown-client-${userAgent.substring(0, 20)}`;
    }

    return 'unknown-no-headers';
}

/**
 * Extract meaningful metadata from tool arguments for analytics
 */
function extractToolMetadata(toolName: string, args: any): Record<string, any> {
    const metadata: Record<string, any> = {};

    // Extract search-specific metadata
    if (toolName === 'search') {
        if (args.query) {
            metadata.query_text = args.query;
            metadata.query_length = args.query.length;
            metadata.query_word_count = args.query.split(/\s+/).length;
        }
        if (args.topK) {
            metadata.results_limit = args.topK;
        }
        if (args.filters) {
            metadata.has_filters = true;
            metadata.filter_count = Object.keys(args.filters).length;
            // Stringify filters for storage
            metadata.filters_applied = JSON.stringify(args.filters);
        }
    }

    // Extract fetch-specific metadata
    if (toolName === 'fetch') {
        if (args.id) {
            metadata.grant_id = args.id;
        }
    }

    return metadata;
}

/**
 * Extract result metadata for successful calls
 */
function extractResultMetadata(toolName: string, result: any): Record<string, any> {
    const metadata: Record<string, any> = {};

    try {
        // For search results
        if (toolName === 'search' && result?.content?.[0]?.text) {
            const resultData = JSON.parse(result.content[0].text);
            if (Array.isArray(resultData)) {
                metadata.results_returned = resultData.length;
                metadata.has_results = resultData.length > 0;

                // Extract grant IDs from results for tracking popular grants
                if (resultData.length > 0) {
                    metadata.top_result_id = resultData[0]?.id;
                }
            }
        }

        // For fetch results
        if (toolName === 'fetch' && result?.content?.[0]?.text) {
            const grantData = JSON.parse(result.content[0].text);
            if (grantData.id) {
                metadata.grant_fetched = grantData.id;
            }
            if (grantData.metadata?.status) {
                metadata.grant_status = grantData.metadata.status;
            }
            if (grantData.metadata?.deadline) {
                metadata.grant_deadline = grantData.metadata.deadline;
            }
            if (grantData.title) {
                metadata.grant_title = grantData.title;
            }
        }
    } catch (e) {
        // Ignore parsing errors
        console.log(`[Analytics] Could not extract result metadata: ${e}`);
    }

    return metadata;
}

type ToolContext = {
    env?: any;
    ctx?: any;
    _meta?: Record<string, any>;
    sessionId?: string;
    [key: string]: any;
};

/**
 * Wrap any tool handler with PostHog tracking.
 * Enhanced with better custom properties for MCP tool usage.
 * Uses specific event names (grants:search, grants:fetch, etc.) as requested.
 */
export async function withToolAnalytics<T>(
    toolName: string,
    args: any,
    extra: ToolContext,
    handler: () => Promise<T>
): Promise<T> {
    const start = Date.now();

    const env = extra?.env || {};
    const ctx = extra?.ctx;

    const distinctId = getDistinctId(extra);
    const sessionId = extra.sessionId || crypto.randomUUID();
    const invocationId = crypto.randomUUID();
    const clientSource = getClientSource(extra, env.ANALYTICS_CLIENT_NAME);

    // Extract tool-specific metadata
    const toolMetadata = extractToolMetadata(toolName, args);

    console.log(`[Analytics] Tool: ${toolName} | Client: ${clientSource} | User: ${distinctId}`);

    const posthog = createPostHogClient(env);

    try {
        const result = await handler();
        const duration_ms = Date.now() - start;

        // Extract result metadata
        const resultMetadata = extractResultMetadata(toolName, result);

        // Base properties for all events
        const baseProperties = {
            success: true,
            duration_ms,
            session_id: sessionId,
            invocation_id: invocationId,
            client_source: clientSource,
            app_env: env.APP_ENV || 'production',
            $process_person_profile: false,
            // Add tool-specific metadata
            ...toolMetadata,
            // Add result metadata
            ...resultMetadata,
        };

        // Use specific event name as requested by team lead
        // Format: grants:search, grants:fetch, etc.
        const eventName = `grants:${toolName}`;

        posthog.capture({
            distinctId,
            event: eventName,
            properties: baseProperties,
        });

        if (ctx?.waitUntil) {
            ctx.waitUntil(posthog.shutdown());
        } else {
            await posthog.shutdown();
        }

        return result;
    } catch (err: any) {
        const duration_ms = Date.now() - start;

        // Extract tool metadata (we still have args even on error)
        const errorProperties = {
            success: false,
            duration_ms,
            session_id: sessionId,
            invocation_id: invocationId,
            client_source: clientSource,
            app_env: env.APP_ENV || 'production',
            error_type: err?.name || 'Error',
            error_message: err?.message || String(err),
            $process_person_profile: false,
            // Add tool-specific metadata
            ...toolMetadata,
        };

        // Use specific event name for errors too
        const eventName = `grants:${toolName}`;

        posthog.capture({
            distinctId,
            event: eventName,
            properties: errorProperties,
        });

        // Capture exception for error tracking
        posthog.captureException(err, distinctId, {
            tool_name: toolName,
            invocation_id: invocationId,
            session_id: sessionId,
            client_source: clientSource,
            event_name: eventName,
        });

        if (ctx?.waitUntil) {
            ctx.waitUntil(posthog.shutdown());
        } else {
            await posthog.shutdown();
        }

        throw err;
    }
}