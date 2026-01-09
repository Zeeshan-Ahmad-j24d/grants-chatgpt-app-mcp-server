- Implement MCP Server Call tracing and analytics with PostHog
    
    Essential to track usage and cost
    
    - Instrument the **MCP server**: tool called, latency, errors, feature usage (i.e. search VS fetch), etc.
        - Our server code has **no special network restrictions** beyond your hosting environment. [OpenAI Developers](https://developers.openai.com/apps-sdk/guides/security-privacy/)
        - We can use the request `_meta` that ChatGPT sends to our MCP server (e.g., **`openai/subject`** is an *anonymized user id* intended for identification/rate limiting). [OpenAI Developers](https://developers.openai.com/apps-sdk/reference/)
    - Example guidance
        
        Below is a practical “do this, then this” setup for **server-side MCP tool analytics + error tracking** in PostHog.
        
        I’ll assume your MCP server is what ChatGPT calls for `tools/call` and your tool handlers can access the request context’s `_meta` (Apps SDK shows `_meta` being passed into tool handlers). [OpenAI Developers](https://developers.openai.com/apps-sdk/reference/)
        
        ---
        
        ## 1) PostHog configuration (one-time)
        
        ### 1.1 Create a project + grab the two values your server needs
        
        In PostHog you need:
        
        - **Project API key** (used for capture endpoints / SDK event ingestion)
        - **Instance address / host** (where events are sent)
        
        PostHog’s Node docs explicitly say you can find both in the **project settings** page. [PostHog](https://posthog.com/docs/libraries/node)
        
        **Host value for PostHog Cloud:**
        
        - US Cloud: `https://us.i.posthog.com`
        - EU Cloud: `https://eu.i.posthog.com`
        - Self-hosted: your own domain
        
        PostHog’s docs call out these exact domains and the “public endpoints” host vs private host difference. [PostHog+1](https://posthog.com/docs/api)
        
        ### 1.2 Turn on privacy-safe defaults (strongly recommended for ChatGPT apps)
        
        These settings reduce risk of accidentally storing sensitive metadata.
        
        **A) Drop IP storage (recommended)**
        
        PostHog notes you should enable **“Discard client IP data”** to drop IP info related to events. [PostHog](https://posthog.com/tutorials/web-redact-properties)
        
        **B) Consider disabling GeoIP enrichment / filtering properties**
        
        PostHog supports “realtime transformations” before storage (redact PII, disable GeoIP enrichment, hashing, IP anonymization, etc.). [PostHog](https://posthog.com/docs/privacy/data-storage)
        
        They also mention using the **Property Filter** app to remove GeoIP data from events. [PostHog](https://posthog.com/docs/product-analytics/privacy)
        
        > For an Apps SDK app, a safe starting posture is: don’t store IP, don’t enrich location, and don’t store raw tool args.
        > 
        
        ### 1.3 Enable Error Tracking in PostHog (optional but recommended)
        
        PostHog error tracking is driven by capturing exception events. PostHog explains exceptions are a special type of event and can be analyzed like other events. [PostHog+1](https://posthog.com/docs/error-tracking/capture)
        
        ---
        
        ## 2) Add environment variables to your MCP server
        
        Set these in your server’s environment (prod + dev):
        
        ```bash
        POSTHOG_API_KEY=phc_...
        POSTHOG_HOST=https://us.i.posthog.com# or https://eu.i.posthog.com / your self-hosted domain
        APP_ENV=production# optional but useful
        APP_VERSION=2026-01-03# optional but useful
        
        ```
        
        The PostHog MCP tutorial uses exactly `POSTHOG_API_KEY` and `POSTHOG_HOST`. [PostHog](https://posthog.com/tutorials/mcp-analytics)
        
        ---
        
        ## 3) Install the PostHog server SDK
        
        ### Node/TypeScript (most common for MCP servers)
        
        ```bash
        npm install posthog-node
        
        ```
        
        This is PostHog’s official Node library, and their docs show the install + initialization pattern. [PostHog+1](https://posthog.com/docs/libraries/node)
        
        ---
        
        ## 4) Create a small PostHog client wrapper (Node/TypeScript)
        
        Create `analytics/posthog.ts`:
        
        ```tsx
        import {PostHog }from"posthog-node";
        
        const apiKey = process.env.POSTHOG_API_KEY;
        const host = process.env.POSTHOG_HOST ??"https://us.i.posthog.com";
        
        exportconst posthog =
          apiKey
            ?newPostHog(apiKey, {
                host,
        
        // Optional: enables automatic capture of uncaught exceptions/unhandled rejections
        // (useful, but you’ll still manually capture tool handler errors below)
        enableExceptionAutocapture:true,
              })
            :null;
        
        exportasyncfunctionshutdownPosthog() {
        if (!posthog)return;
        await posthog.shutdown();// flushes queued events
        }
        
        ```
        
        Notes:
        
        - PostHog’s Node docs show `new PostHog(apiKey, { host })` and calling `shutdown()` to flush. [PostHog+1](https://posthog.com/docs/libraries/node)
        - Enabling exception autocapture is documented in their Node error tracking install guide via `enableExceptionAutocapture: true`. [PostHog+1](https://posthog.com/docs/error-tracking/installation/node)
        
        ---
        
        ## 5) Implement an MCP “tool wrapper” that captures analytics + exceptions
        
        Create `analytics/withToolAnalytics.ts`:
        
        ```tsx
        import cryptofrom"crypto";
        import { posthog }from"./posthog";
        
        functionsha256(input:string) {
        return crypto.createHash("sha256").update(input).digest("hex");
        }
        
        /**
         * Apps SDK tool calls can include _meta["openai/subject"] (anonymized user id).
         * Use it as a pseudonymous distinctId (ideally hashed) for analytics.
         */
        functiondistinctIdFromOpenAIMeta(meta:any):string {
        const subject = meta?.["openai/subject"];// anonymized user id
        if (!subject)return"unknown";
        return`oai_${sha256(String(subject))}`;
        }
        
        typeToolContext = {_meta?:Record<string,any> };
        
        /**
         * Wrap any tool handler with PostHog tracking.
         * - Sends a "tool executed" event with duration + success.
         * - Captures exceptions into PostHog Error Tracking.
         */
        exportasyncfunction withToolAnalytics<T>(
        toolName:string,
        ctx:ToolContext |undefined,
        handler:() =>Promise<T>
        ):Promise<T> {
        const start =Date.now();
        const meta = ctx?._meta;
        const distinctId =distinctIdFromOpenAIMeta(meta);
        const invocationId = crypto.randomUUID();
        
        try {
        const result =awaithandler();
        const duration_ms =Date.now() - start;
        
            posthog?.capture({
              distinctId,
        event:"tool executed",
        properties: {
        tool_name: toolName,
        success:true,
                duration_ms,
        invocation_id: invocationId,
        app_env: process.env.APP_ENV,
        app_version: process.env.APP_VERSION,
        
        // Optional privacy-friendly choice: prevent person profile creation
        // (still lets you analyze events, but doesn’t build rich "person" objects)
        $process_person_profile:false,
              },
            });
        
        return result;
          }catch (err:any) {
        const duration_ms =Date.now() - start;
        
        // 1) Analytics event so you can graph failure rate & latency
            posthog?.capture({
              distinctId,
        event:"tool executed",
        properties: {
        tool_name: toolName,
        success:false,
                duration_ms,
        invocation_id: invocationId,
        error_type: err?.name ??"Error",
        app_env: process.env.APP_ENV,
        app_version: process.env.APP_VERSION,
        $process_person_profile:false,
              },
            });
        
        // 2) Error Tracking event for stack traces + grouping
            posthog?.captureException(err, distinctId, {
        tool_name: toolName,
              duration_ms,
        invocation_id: invocationId,
        app_env: process.env.APP_ENV,
        app_version: process.env.APP_VERSION,
            });
        
        throw err;
          }
        }
        
        ```
        
        Why these choices are grounded in docs:
        
        - Apps SDK explicitly documents `_meta["openai/subject"]` as an “anonymized user id” sent on tool calls. [OpenAI Developers](https://developers.openai.com/apps-sdk/reference/)
        - PostHog Node SDK supports `capture()` for custom events and recommends object/verb naming like `tool executed`. [PostHog](https://posthog.com/docs/libraries/node)
        - PostHog Node SDK supports `captureException(error, distinctId, props)` for error tracking. [PostHog+1](https://posthog.com/docs/error-tracking/installation/node)
        - `$process_person_profile: false` is documented as the way to capture anonymous events without creating person profiles. [PostHog](https://posthog.com/docs/libraries/node)
        
        ---
        
        ## 6) Wrap each MCP tool handler
        
        ### If your handler signature includes `(_args, { _meta })` (Apps SDK style)
        
        Apps SDK reference shows this exact pattern for reading `_meta` from tool calls. [OpenAI Developers](https://developers.openai.com/apps-sdk/reference/)
        
        Example:
        
        ```tsx
        import { withToolAnalytics }from"./analytics/withToolAnalytics";
        
        // Pseudocode – adapt to how you register tools:
        server.registerTool(
        "recommend_cafe",
          {
        title:"Recommend a cafe",
        inputSchema: {type:"object" },
          },
        async (args:any,ctx: {_meta?:any }) => {
        returnwithToolAnalytics("recommend_cafe", ctx,async () => {
        // your real logic here
        returnawaitrecommendCafe(args, ctx);
            });
          }
        );
        
        ```
        
        ### If your MCP framework doesn’t pass `_meta` to tool handlers
        
        Still wrap the tool — you’ll just have `distinctId = "unknown"` and no OpenAI metadata.
        
        The wrapper approach is exactly how PostHog’s MCP analytics tutorial instruments tools without changing business logic. [PostHog+1](https://posthog.com/tutorials/mcp-analytics)
        
        ---
        
        ## 7) Flush on shutdown (don’t lose events)
        
        Add this once at server startup:
        
        ```tsx
        import { shutdownPosthog }from"./analytics/posthog";
        
        process.on("SIGINT",async () => {
        awaitshutdownPosthog();
          process.exit(0);
        });
        
        process.on("SIGTERM",async () => {
        awaitshutdownPosthog();
          process.exit(0);
        });
        
        ```
        
        PostHog’s Node docs emphasize calling `shutdown()` to flush queued/batched events, and they note special settings for short-lived/serverless environments. [PostHog+1](https://posthog.com/docs/libraries/node)
        
        ---
        
        ## 8) What you should (and shouldn’t) send
        
        ### Send (safe, useful)
        
        - `tool_name`
        - `duration_ms`
        - `success` boolean
        - coarse deployment metadata (`app_env`, `app_version`)
        - an internal correlation id (`invocation_id`)
        
        ### Avoid sending
        
        - raw tool arguments (could include user content / PII)
        - full `openai/userAgent` strings unless you really need them
        - precise location fields (Apps SDK mentions location hints can include lat/long). [OpenAI Developers](https://developers.openai.com/apps-sdk/reference/)
        
        ---
        
        ## 9) Verify in PostHog + create the basics
        
        ### 9.1 Verify events are arriving
        
        Once you run your server and invoke tools, you should see:
        
        - A custom event like **`tool executed`**
        - Exception events in **Error Tracking** (from `captureException`) [PostHog+1](https://posthog.com/docs/error-tracking/capture)
        
        ### 9.2 Create 3 core insights
        
        In PostHog “Insights”, build:
        
        1. **Tool usage**
            
            Count of `tool executed` grouped by `tool_name`
            
        2. **Latency**
            
            P95 (or average) of `duration_ms` grouped by `tool_name`
            
        3. **Failure rate**
            
            `tool executed` where `success = false`, grouped by `tool_name`
            
        
        (These don’t require special setup beyond capturing the event.)
        
        ---
        
        ## Minimal checklist
        
        - [ ]  PostHog project created, you copied **Project API key** + chose correct **host** [PostHog+1](https://posthog.com/docs/libraries/node)
        - [ ]  Enabled **Discard client IP data** (recommended) [PostHog](https://posthog.com/tutorials/web-redact-properties)
        - [ ]  `posthog-node` installed, client initialized with `{ host }` [PostHog+1](https://posthog.com/docs/libraries/node)
        - [ ]  Tool wrapper emits `capture()` + `captureException()` [PostHog+1](https://posthog.com/docs/libraries/node)
        - [ ]  Wrapper uses `_meta["openai/subject"]` (hashed) as `distinctId` [OpenAI Developers](https://developers.openai.com/apps-sdk/reference/)
        - [ ]  `shutdown()` on SIGTERM/SIGINT [PostHog+1](https://posthog.com/docs/libraries/node)
        
        ---
        
        If you paste (or describe) **how your MCP server is structured** (Node + `@modelcontextprotocol/sdk`? Python? HTTP transport?), I can tailor the wrapper to your exact tool registration API so you can drop it in with minimal edits.
        
        ChatGPT can make mistakes. Check important info.