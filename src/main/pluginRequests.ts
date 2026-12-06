import { z } from "zod";

import type {
  PluginInstallScope,
  SavePluginMcpServerRequest,
} from "../shared/types.js";

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/u;
const PLUGIN_ID = /^(?:@?[A-Za-z0-9][A-Za-z0-9._+-]*\/)?[A-Za-z0-9][A-Za-z0-9._+-]*(?:@[A-Za-z0-9][A-Za-z0-9._+-]*)?$/u;
const MCP_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const PLUGIN_MCP_ID = /^plugin:[A-Za-z0-9][A-Za-z0-9._-]*:[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;
const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function safeArgument(maxLength: number) {
  return z
    .string()
    .trim()
    .min(1)
    .max(maxLength)
    .refine((value) => !CONTROL_CHARACTERS.test(value), {
      message: "control characters are not allowed",
    })
    .refine((value) => !value.startsWith("-"), {
      message: "values may not start with '-'",
    });
}

const pluginIdSchema = safeArgument(255).regex(PLUGIN_ID, {
  message: "invalid plugin identifier",
});

const marketplaceNameSchema = safeArgument(128).regex(MCP_NAME, {
  message: "invalid marketplace name",
});

const mcpNameSchema = safeArgument(128)
  .regex(MCP_NAME, { message: "invalid MCP server name" })
  .refine((value) => !RESERVED_KEYS.has(value), {
    message: "reserved MCP server name",
  });

const environmentEntrySchema = z
  .object({
    name: z
      .string()
      .min(1)
      .max(128)
      .regex(ENV_NAME, { message: "invalid environment variable name" })
      .refine((value) => !RESERVED_KEYS.has(value), {
        message: "reserved environment variable name",
      }),
    configured: z.boolean(),
    value: z
      .string()
      .max(65_536)
      .refine((value) => !value.includes("\u0000"), {
        message: "environment values may not contain NUL",
      })
      .optional(),
    sensitive: z.boolean().optional(),
  })
  .strict();

export const mcpOAuthSchema = z.object({
  clientId: z.string().trim().min(1).max(2048).refine((value) => !CONTROL_CHARACTERS.test(value)).optional(),
  scopes: z.array(z.string().regex(/^[\x21\x23-\x5b\x5d-\x7e]{1,256}$/u)).max(64).optional(),
  authServerMetadataUrl: z.string().max(4096).url().refine((value) => {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.hash;
  }).optional(),
  callbackPort: z.number().int().min(1024).max(65535).optional(),
}).strict();

const saveMcpSchema = z
  .object({
    revision: z
      .string()
      .min(1)
      .max(256)
      .refine((value) => !CONTROL_CHARACTERS.test(value), {
        message: "invalid revision",
      })
      .optional(),
    originalName: mcpNameSchema.optional(),
    name: mcpNameSchema,
    transport: z.enum(["stdio", "http", "sse"]),
    command: z
      .string()
      .trim()
      .min(1)
      .max(4096)
      .refine((value) => !value.includes("\u0000"), {
        message: "command may not contain NUL",
      })
      .optional(),
    args: z
      .array(
        z
          .string()
          .max(8192)
          .refine((value) => !value.includes("\u0000"), {
            message: "arguments may not contain NUL",
          }),
      )
      .max(128),
    url: z
      .string()
      .trim()
      .max(4096)
      .url()
      .refine((value) => {
        const url = new URL(value);
        return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !url.hash;
      }, { message: "MCP URL must use HTTP or HTTPS without embedded credentials or fragments" })
      .optional(),
    env: z.array(environmentEntrySchema).max(128),
    envPassthrough: z
      .array(
        z
          .string()
          .min(1)
          .max(128)
          .regex(ENV_NAME, { message: "invalid passthrough variable name" }),
      )
      .max(128),
    cwd: z
      .string()
      .trim()
      .min(1)
      .max(4096)
      .refine((value) => !value.includes("\u0000"), {
        message: "working directory may not contain NUL",
      })
      .optional(),
    oauth: mcpOAuthSchema.nullable().optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.transport === "stdio" && value.oauth != null) {
      context.addIssue({ code: "custom", path: ["oauth"], message: "OAuth requires a remote server" });
    }
    if (value.transport === "stdio" && value.command === undefined) {
      context.addIssue({
        code: "custom",
        path: ["command"],
        message: "stdio servers require a command",
      });
    }
    if (value.transport !== "stdio" && value.url === undefined) {
      context.addIssue({
        code: "custom",
        path: ["url"],
        message: "remote servers require a URL",
      });
    }
    const envNames = value.env.map((entry) => entry.name);
    if (new Set(envNames).size !== envNames.length) {
      context.addIssue({
        code: "custom",
        path: ["env"],
        message: "environment variable names must be unique",
      });
    }
    if (new Set(value.envPassthrough).size !== value.envPassthrough.length) {
      context.addIssue({
        code: "custom",
        path: ["envPassthrough"],
        message: "passthrough variable names must be unique",
      });
    }
  });

function parse<T>(schema: z.ZodType<T>, input: unknown, label: string): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const detail = result.error.issues
    .slice(0, 3)
    .map((issue) => `${issue.path.join(".") || label}: ${issue.message}`)
    .join("; ");
  throw new Error(`Invalid ${label}: ${detail}`);
}

export function parsePluginId(input: unknown): string {
  return parse(pluginIdSchema, input, "plugin identifier");
}

export function parseMarketplaceName(input: unknown): string {
  return parse(marketplaceNameSchema, input, "marketplace name");
}

export function parseOptionalMarketplaceName(input: unknown): string | undefined {
  return input === undefined
    ? undefined
    : parseMarketplaceName(input);
}

export function parseOptionalPluginScope(
  input: unknown,
): PluginInstallScope | undefined {
  return input === undefined
    ? undefined
    : parse(z.enum(["user", "project", "local"]), input, "plugin scope");
}

export function parseMcpName(input: unknown): string {
  return parse(mcpNameSchema, input, "MCP server name");
}

/** Plugin operations use Core's scoped identity, not a custom server name. */
export function parseMcpOperationName(input: unknown): string {
  return parse(z.string().min(1).max(512).refine((value) =>
    (MCP_NAME.test(value) && value.length <= 128 && !RESERVED_KEYS.has(value)) || PLUGIN_MCP_ID.test(value),
  { message: "invalid MCP server identifier" }), input, "MCP server identifier");
}

export function parseBoolean(input: unknown, label: string): boolean {
  return parse(z.boolean(), input, label);
}

/** `{ catalog: true }` from the Plugins page; anything else reads no catalog. */
export function parsePluginStatusOptions(input: unknown): { readonly catalog?: boolean } {
  if (input === undefined) return {};
  return parse(z.object({ catalog: z.boolean().optional() }).strict(), input, "plugin status request");
}

export function parseSavePluginMcpServerRequest(
  input: unknown,
): SavePluginMcpServerRequest {
  return parse(saveMcpSchema, input, "MCP server request");
}
