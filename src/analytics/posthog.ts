// src/analytics/posthog.ts
import { PostHog } from 'posthog-node';

/**
 * Creates a PostHog client using the provided environment variables.
 * Designed for serverless environments where flushing must be explicit or immediate.
 */
export function createPostHogClient(env: { POSTHOG_API_KEY: string; POSTHOG_HOST?: string }) {
    return new PostHog(env.POSTHOG_API_KEY, {
        host: env.POSTHOG_HOST || 'https://eu.i.posthog.com',
        flushAt: 1, // Capture and send immediately
        flushInterval: 0,
    });
}
