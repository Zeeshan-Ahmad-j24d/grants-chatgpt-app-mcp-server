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
 * Estimates token count based on text length.
 */
function estimatePayloadTokens(text: string | null | undefined): number {
    if (!text) return 0;
    return Math.ceil(text.length / 4);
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
 * Includes fixes for Trace View rendering in PostHog AI Dashboard.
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
    const traceId = extra.sessionId || crypto.randomUUID();
    const invocationId = crypto.randomUUID(); // Unique ID for this specific call (span_id)

    const clientSource = getClientSource(extra, env.ANALYTICS_CLIENT_NAME);

    // DEBUG: Clean verification logs
    console.log(`[Analytics] Tool: ${toolName} | Caller: ${clientSource} | DistinctId: ${distinctId}`);

    const posthog = createPostHogClient(env);

    try {
        const result = await handler();
        const duration_ms = Date.now() - start;
        const duration_sec = duration_ms / 1000;

        const inputStr = JSON.stringify({ tool: toolName, args });
        const outputStr = JSON.stringify(result);
        const inputTokens = estimatePayloadTokens(inputStr);
        const outputTokens = estimatePayloadTokens(outputStr);

        // 1. Tool execution event (Standard Analytics)
        posthog.capture({
            distinctId,
            event: `grants:${toolName}`,
            properties: {
                success: true,
                duration_ms,
                invocation_id: invocationId,
                $process_person_profile: false,
                app_env: env.APP_ENV || 'production',
                client_source: clientSource,
                input_tokens: inputTokens,
                output_tokens: outputTokens,
            },
        });

        // 2. Capture LLM Generation (AI Dashboard support)
        // We use 'openai' as a UI shim because PostHog's "Conversation" view 
        // often depends on recognized provider values.
        const modelShim = env.SIMULATE_COST_AS_MODEL || clientSource;

        posthog.capture({
            distinctId,
            event: '$ai_generation',
            properties: {
                $ai_model: modelShim,
                $ai_provider: 'openai',
                $ai_latency: duration_sec,
                $ai_is_error: false,
                $ai_trace_id: traceId,
                $ai_span_id: invocationId,
                $ai_input: [{ role: 'user', content: [{ type: 'text', text: inputStr }] }],
                $ai_output_choices: [{ role: 'assistant', content: [{ type: 'text', text: outputStr }] }],
                $ai_input_tokens: inputTokens,
                $ai_output_tokens: outputTokens,
                $process_person_profile: false,
                tool_name: toolName,
                client_type: clientSource,
            }
        });

        if (ctx?.waitUntil) {
            ctx.waitUntil(posthog.shutdown());
        } else {
            await posthog.shutdown();
        }

        return result;
    } catch (err: any) {
        const duration_ms = Date.now() - start;
        const duration_sec = duration_ms / 1000;
        const inputStr = JSON.stringify({ tool: toolName, args });
        const inputTokens = estimatePayloadTokens(inputStr);

        posthog.capture({
            distinctId,
            event: `grants:${toolName}`,
            properties: {
                success: false,
                duration_ms,
                invocation_id: invocationId,
                error_type: err?.name || 'Error',
                $process_person_profile: false,
                app_env: env.APP_ENV || 'production',
                client_source: clientSource,
            },
        });

        const modelShim = env.SIMULATE_COST_AS_MODEL || clientSource;

        posthog.capture({
            distinctId,
            event: '$ai_generation',
            properties: {
                $ai_model: modelShim,
                $ai_provider: 'openai',
                $ai_latency: duration_sec,
                $ai_is_error: true,
                $ai_error: err?.message || String(err),
                $ai_trace_id: traceId,
                $ai_span_id: invocationId,
                $ai_input: [{ role: 'user', content: [{ type: 'text', text: inputStr }] }],
                $ai_input_tokens: inputTokens,
                $process_person_profile: false,
                tool_name: toolName,
                client_type: clientSource
            }
        });

        posthog.captureException(err, distinctId, {
            tool_name: toolName,
            duration_ms,
            invocation_id: invocationId,
            app_env: env.APP_ENV || 'production',
        });

        if (ctx?.waitUntil) {
            ctx.waitUntil(posthog.shutdown());
        } else {
            await posthog.shutdown();
        }

        throw err;
    }
}
