import { z } from 'zod';
import type { ApiToolConfig } from '../types.js';

const SERVICE_GET_TOOL_NAME = 'aiven_service_get';

/** Client-side input: which large arrays to return in full instead of as counts. */
const INCLUDE_PARAM = 'include';

/**
 * Large arrays returned as `<key>_count` by default. Callers who need the full list pass
 * them in `include`.
 */
const SUMMARIZED_ARRAYS: readonly string[] = ['acl', 'backups', 'topics', 'users'];

/** Values accepted by `include`. `maintenance` returns the full object, including `updates`. */
const INCLUDABLE = ['acl', 'backups', 'topics', 'users', 'maintenance'] as const;

/**
 * Keys emitted first on `aiven_service_get` so MCP_MAX_TOOL_RESULT_CHARS trimming
 * keeps plan/state/connectivity metadata before large inline arrays.
 */
const SERVICE_CORE_FIRST: readonly string[] = [
  'service_name',
  'service_type',
  'service_type_description',
  'state',
  'plan',
  'plan_price_usd',
  'cloud_name',
  'cloud_description',
  'create_time',
  'update_time',
  'termination_protection',
  'disk_space_mb',
  'node_count',
  'node_cpu_count',
  'node_memory_mb',
  'metadata',
  'features',
  'tags',
  'project_vpc_id',
  'service_integrations',
  'server_group',
  'cmk_id',
  'group_list',
  'is_cluster_plan',
  'service_notifications',
  'tech_emails',
  'connection_info',
  'service_uri',
  'service_uri_params',
  'user_config',
];

/** Large or unbounded arrays/objects moved to the end of the serialized `service` object. */
const SERVICE_BULKY_LAST: readonly string[] = [
  'acl',
  'backups',
  'components',
  'connection_pools',
  'databases',
  'maintenance',
  'node_states',
  'topics',
  'users',
];

const coreFirstSet = new Set(SERVICE_CORE_FIRST);
const bulkyLastSet = new Set(SERVICE_BULKY_LAST);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function reorderServiceFields(service: Record<string, unknown>): Record<string, unknown> {
  const ordered: Record<string, unknown> = {};

  for (const key of SERVICE_CORE_FIRST) {
    if (key in service) ordered[key] = service[key];
  }

  for (const key of Object.keys(service)) {
    if (!coreFirstSet.has(key) && !bulkyLastSet.has(key)) {
      ordered[key] = service[key];
    }
  }

  for (const key of SERVICE_BULKY_LAST) {
    if (key in service) ordered[key] = service[key];
  }

  return ordered;
}

/**
 * Replace large arrays with their counts unless the caller asked for them in `include`.
 * `maintenance.updates` is summarized inside the `maintenance` object.
 */
export function summarizeServiceArrays(
  service: Record<string, unknown>,
  include: ReadonlySet<string>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(service)) {
    if (SUMMARIZED_ARRAYS.includes(key) && Array.isArray(value) && !include.has(key)) {
      out[`${key}_count`] = value.length;
    } else if (
      key === 'maintenance' &&
      isRecord(value) &&
      Array.isArray(value['updates']) &&
      !include.has('maintenance')
    ) {
      const { updates, ...rest } = value;
      out[key] = { ...rest, updates_count: (updates as unknown[]).length };
    } else {
      out[key] = value;
    }
  }
  return out;
}

function parseInclude(args: Record<string, unknown>): Set<string> {
  const raw = args[INCLUDE_PARAM];
  if (!Array.isArray(raw)) return new Set();
  return new Set(raw.filter((item): item is string => typeof item === 'string'));
}

export function shapeServiceGetResponse(
  data: Record<string, unknown>,
  args: Record<string, unknown> = {}
): Record<string, unknown> {
  const service = data['service'];
  if (!isRecord(service)) {
    return data;
  }
  const summarized = summarizeServiceArrays(service, parseInclude(args));
  return {
    ...data,
    service: reorderServiceFields(summarized),
  };
}

/** Add the `include` selector to the tool's input schema. */
function extendServiceGetSchema(baseSchema: z.ZodType): z.ZodType {
  if (!(baseSchema instanceof z.ZodObject)) return baseSchema;
  return baseSchema
    .extend({
      [INCLUDE_PARAM]: z
        .array(z.enum(INCLUDABLE))
        .optional()
        .describe(
          'Large arrays to return in full. By default, acl, backups, topics and users are ' +
            'returned as counts (for example topics_count), and maintenance.updates as ' +
            'maintenance.updates_count. Pass e.g. ["topics"] to get the full list.'
        ),
    })
    .passthrough();
}

export function serviceGetConfigOverrides(
  toolName: string,
  baseSchema: z.ZodType
): Partial<Pick<ApiToolConfig, 'inputSchema' | 'postProcess' | 'clientOnlyParams'>> {
  if (toolName !== SERVICE_GET_TOOL_NAME) return {};
  return {
    inputSchema: extendServiceGetSchema(baseSchema),
    postProcess: (data, args) => shapeServiceGetResponse(data, args),
    clientOnlyParams: [INCLUDE_PARAM],
  };
}
