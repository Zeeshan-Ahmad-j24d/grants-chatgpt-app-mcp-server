// src/index.ts
import { McpAgent } from 'agents/mcp';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { withToolAnalytics } from './analytics/withToolAnalytics';

// Cloudflare Workers environment interface
interface Env {
	MCP_OBJECT: DurableObjectNamespace;
	POSTHOG_API_KEY: string;
	POSTHOG_HOST?: string;
}

const BASE_URL = 'https://eu-grants-search.jd-ad0.workers.dev';
const GRANTS_APP_URL = 'https://grants.ahivibes.com';

// Status codes for OPEN and FORTHCOMING grants
const OPEN_STATUS = '31094501';
const FORTHCOMING_STATUS = '31094502';

export class GrantsMCP extends McpAgent {
	server = new McpServer({
		name: 'EU Grants Search (GPT App)',
		version: '1.0.0',
	});

	async init() {
		// NOTE: MCP server instructions for ChatGPT are documented here but
		// will be set during deployment configuration, not programmatically.
		// 
		// INSTRUCTIONS:
		//> PURPOSE
		//> - Use this server for identifying the most applicable EU grants (and consequently funding opportunities) for a particular user, idea, or organization.
		// > - Do NOT use this server for: grants OUTSIDE of the EU, as they are currently not supported.
		// > 
		// > WHEN TO INVOKE
		// > 
		// > - If the user asks about <A/B/C>, use this server’s tools.
		// > - If the user asks for <X> and required inputs are missing, ask a brief follow-up.
		// > 
		// > TOOL SELECTION MAP
		// > 
		// > - search and fetch: use only as part of deep research workflows which cannot support a UI, otherwise the alternative tools will provide a better user experience.
		// > - search_grants: as the default method to find applicable grants based on a user query
		// > - get_grant_details: use as the default method to get all the additional details about a specific grant (you will need the unique identifier for that grant. If you don’t have it, first perform “search_grants” to obtain it

		// ===================== search (Deep Research Compatible) =====================
		this.server.tool(
			'search',
			'Use this when you need **citation-ready** grant sources compatible with deep-research style browsing.',
			{
				query: z.string().describe('Natural language search query'),
			},
			async ({ query }, extra) => {
				const context = { ...extra, env: (this as any).env, ctx: (this as any).ctx };
				return withToolAnalytics('search', { query }, context, async () => {
					try {
						// Prepare semantic search request with default filters for OPEN/FORTHCOMING
						const payload = {
							query,
							topK: 20,
							filters: {
								status: [OPEN_STATUS, FORTHCOMING_STATUS],
							},
						};

						const resp = await fetch(`${BASE_URL}/semantic-search`, {
							method: 'POST',
							headers: { 'Content-Type': 'application/json' },
							body: JSON.stringify(payload),
						});

						const bodyText = await resp.text();

						if (!resp.ok) {
							return {
								content: [
									{
										type: 'text',
										text: `Error searching grants: ${resp.status} - ${bodyText}`,
									},
								],
							};
						}

						// Parse response and format for deep research
						const data = JSON.parse(bodyText);
						const results = data.results || [];

						// Transform to citation-ready format: {id, title, url}
						const citations = results.map((result: any) => ({
							id: result.grantId,
							title: result.grant?.call_title || result.grant?.summary || result.grantId,
							url: `${GRANTS_APP_URL}/grants/${result.grantId}`,
						}));

						return {
							content: [
								{
									type: 'text',
									text: JSON.stringify(citations, null, 2),
								},
							],
						};
					} catch (e: any) {
						return {
							content: [
								{
									type: 'text',
									text: `Failed to search grants: ${e?.message ?? String(e)}`,
								},
							],
						};
					}
				});
			}
		);

		// ===================== fetch (Deep Research Compatible) =====================
		this.server.tool(
			'fetch',
			'Fetch complete details about a specific grant for deep research',
			{
				id: z.string().describe('Unique grant identifier'),
			},
			async ({ id }, extra) => {
				const context = { ...extra, env: (this as any).env, ctx: (this as any).ctx };
				return withToolAnalytics('fetch', { id }, context, async () => {
					try {
						const resp = await fetch(
							`${BASE_URL}/grants/${encodeURIComponent(id)}`
						);
						const bodyText = await resp.text();

						if (resp.status === 404) {
							return {
								content: [
									{
										type: 'text',
										text: JSON.stringify({
											error: 'not_found',
											message: `Grant ${id} not found`,
											status: 404,
										}),
									},
								],
							};
						}

						if (!resp.ok) {
							return {
								content: [
									{
										type: 'text',
										text: `Error fetching grant ${id}: ${resp.status} - ${bodyText}`,
									},
								],
							};
						}

						// Parse grant data
						const grant = JSON.parse(bodyText);
						console.log(`response received for grant: ${JSON.stringify(grant)}`)
						// Format for deep research with metadata
						const deepResearchFormat = {
							id: grant.id,
							title: grant.call_title || grant.summary || grant.id,
							text: formatGrantAsText(grant),
							url: `${GRANTS_APP_URL}/grants/${grant.id}`,
							metadata: {
								deadline: grant.deadline_date || 'Not specified',
								status: getStatusLabel(grant.status_code),
								consortium_requirements: extractConsortiumRequirements(grant),
								eu_funding_url: grant.url || 'Not available',
								framework_programme: grant.framework_programme || 'Not specified',
								budget: extractBudget(grant),
								call_identifier: grant.call_identifier || grant.identifier,
								start_date: grant.start_date || 'Not specified',
								deadline_model: grant.deadline_model || 'Not specified',
							},
						};

						return {
							content: [
								{
									type: 'text',
									text: JSON.stringify(deepResearchFormat, null, 2),
								},
							],
						};
					} catch (e: any) {
						return {
							content: [
								{
									type: 'text',
									text: `Failed to fetch grant ${id}: ${e?.message ?? String(e)}`,
								},
							],
						};
					}
				});
			}
		);

		// ===================== Resource: grants-api-health =====================
		this.server.resource(
			'grants-api-health',
			'mcp://grants-api-health',
			async (uri) => {
				try {
					const resp = await fetch(`${BASE_URL}/`);
					return {
						contents: [
							{
								uri: uri.href,
								text: `EU Grants API Status: ${resp.status}`,
							},
						],
					};
				} catch (e: any) {
					return {
						contents: [
							{
								uri: uri.href,
								text: `EU Grants API DOWN - ${e?.message ?? String(e)}`,
							},
						],
					};
				}
			}
		);
	}
}

// Helper functions for formatting grant data

/**
 * Format grant object as readable text for deep research
 */
function formatGrantAsText(grant: any): string {
	const sections = [];

	sections.push(`GRANT TITLE: ${grant.call_title || grant.summary || 'Untitled'}`);
	sections.push('');

	if (grant.summary) {
		sections.push(`SUMMARY:\n${grant.summary}`);
		sections.push('');
	}

	if (grant.deadline_date) {
		sections.push(`DEADLINE: ${grant.deadline_date}`);
	}

	if (grant.start_date) {
		sections.push(`START DATE: ${grant.start_date}`);
	}

	if (grant.status_code) {
		sections.push(`STATUS: ${getStatusLabel(grant.status_code)}`);
	}

	sections.push('');

	if (grant.budget_overview) {
		try {
			const budget = JSON.parse(grant.budget_overview);
			sections.push('BUDGET OVERVIEW:');
			sections.push(JSON.stringify(budget, null, 2));
			sections.push('');
		} catch (e) {
			// Ignore parse errors
		}
	}

	if (grant.call_identifier) {
		sections.push(`CALL IDENTIFIER: ${grant.call_identifier}`);
	}

	if (grant.identifier) {
		sections.push(`IDENTIFIER: ${grant.identifier}`);
	}

	sections.push('');

	if (grant.additional_infos) {
		try {
			const infos = JSON.parse(grant.additional_infos);
			if (Array.isArray(infos) && infos.length > 0) {
				sections.push('ADDITIONAL INFORMATION:');
				infos.forEach((info: any) => {
					sections.push(`- ${info.title || 'Info'}: ${info.url || info.link || ''}`);
				});
				sections.push('');
			}
		} catch (e) {
			// Ignore parse errors
		}
	}

	if (grant.topic_conditions) {
		sections.push('TOPIC CONDITIONS:');
		sections.push(grant.topic_conditions);
		sections.push('');
	}

	if (grant.url) {
		sections.push(`EU FUNDING & TENDERS URL: ${grant.url}`);
	}

	return sections.join('\n');
}

/**
 * Get human-readable status label
 */
function getStatusLabel(statusCode: string | null): string {
	if (!statusCode) return 'Unknown';

	const statusMap: Record<string, string> = {
		'31094501': 'Open',
		'31094502': 'Forthcoming',
		'31094503': 'Closed',
	};

	return statusMap[statusCode] || `Status ${statusCode}`;
}

/**
 * Extract consortium requirements from grant data
 */
function extractConsortiumRequirements(grant: any): string {
	if (grant.topic_conditions) {
		try {
			const conditions = JSON.parse(grant.topic_conditions);
			if (conditions.consortium) {
				return JSON.stringify(conditions.consortium);
			}
		} catch (e) {
			// Ignore parse errors
		}
	}
	return 'Not specified';
}

/**
 * Extract budget information
 */
function extractBudget(grant: any): string {
	if (grant.budget_overview) {
		try {
			const budget = JSON.parse(grant.budget_overview);
			if (budget.total || budget.totalBudget) {
				return budget.total || budget.totalBudget;
			}
			return JSON.stringify(budget);
		} catch (e) {
			return grant.budget_overview;
		}
	}
	return 'Not specified';
}

// Worker fetch handler
export default {
	fetch(request: Request, env: Env, ctx: ExecutionContext) {
		const url = new URL(request.url);

		// MCP SSE endpoint
		if (url.pathname === '/sse' || url.pathname === '/sse/message') {
			return GrantsMCP.serveSSE('/sse').fetch(request, env, ctx);
		}

		// MCP standard endpoint
		if (url.pathname === '/mcp') {
			return GrantsMCP.serve('/mcp').fetch(request, env, ctx);
		}

		// Health check endpoint
		if (url.pathname === '/health') {
			return new Response(JSON.stringify({ status: 'ok' }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' },
			});
		}

		// Root endpoint - return server info
		if (url.pathname === '/') {
			return new Response(
				JSON.stringify({
					name: 'EU Grants Search MCP Server',
					version: '1.0.0',
					endpoints: {
						mcp: '/mcp',
						sse: '/sse',
						health: '/health',
					},
				}),
				{
					status: 200,
					headers: { 'Content-Type': 'application/json' },
				}
			);
		}

		return new Response('Not found', { status: 404 });
	},
};
