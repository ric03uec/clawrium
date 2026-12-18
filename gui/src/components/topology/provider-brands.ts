/**
 * Provider logo registry: maps provider_type to display metadata,
 * icon component, and brand accent color for the topology view.
 */

import { type ComponentType } from "react";

import { AwsIcon } from "@/components/icons/aws";
import { AnthropicIcon } from "@/components/icons/anthropic";
import { OpenAiIcon } from "@/components/icons/openai";
import { OpenRouterIcon } from "@/components/icons/openrouter";
import { OllamaIcon } from "@/components/icons/ollama";
import { NvidiaIcon } from "@/components/icons/nvidia";
import { AmdIcon } from "@/components/icons/amd";

import { type AcceleratorVendor } from "@/lib/types";

interface IconProps {
  className?: string;
  title?: string;
}

export interface ProviderBrand {
  label: string;
  Icon: ComponentType<IconProps>;
  /** CSS color string for left-border accent and icon tinting */
  accentColor: string;
  /** Whether this is a local inference provider */
  isLocal: boolean;
}

const BEDROCK_BRAND: ProviderBrand = {
  label: "AWS Bedrock",
  Icon: AwsIcon,
  accentColor: "#FF9900",
  isLocal: false,
};

const ANTHROPIC_BRAND: ProviderBrand = {
  label: "Anthropic",
  Icon: AnthropicIcon,
  accentColor: "#D4A574",
  isLocal: false,
};

const CLAUDE_CODE_BRAND: ProviderBrand = {
  label: "Claude Code",
  Icon: AnthropicIcon,
  accentColor: "#D4A574",
  isLocal: false,
};

const OPENAI_BRAND: ProviderBrand = {
  label: "OpenAI",
  Icon: OpenAiIcon,
  accentColor: "#171717",
  isLocal: false,
};

const CODEX_BRAND: ProviderBrand = {
  label: "OpenAI Codex",
  Icon: OpenAiIcon,
  accentColor: "#171717",
  isLocal: false,
};

const OPENROUTER_BRAND: ProviderBrand = {
  label: "OpenRouter",
  Icon: OpenRouterIcon,
  accentColor: "#6366F1",
  isLocal: false,
};

const OLLAMA_BRAND: ProviderBrand = {
  label: "Ollama",
  Icon: OllamaIcon,
  accentColor: "#808080",
  isLocal: true,
};

// Keyed by registry provider type id. Types sharing a family share a brand.
// vllm has no brand entry and uses the generic fallback, as litellm did.
const PROVIDER_BRANDS: Record<string, ProviderBrand> = {
  "anthropic-api-key": ANTHROPIC_BRAND,
  "openai-api-key": OPENAI_BRAND,
  "openrouter-api-key": OPENROUTER_BRAND,
  ollama: OLLAMA_BRAND,
  "claude-code-oauth": CLAUDE_CODE_BRAND,
  "claude-code-api-key": CLAUDE_CODE_BRAND,
  "codex-oauth": CODEX_BRAND,
  "bedrock-sso": BEDROCK_BRAND,
  "bedrock-access-keys": BEDROCK_BRAND,
};

/** NVIDIA-specific brand for local GPU inference (ollama on NVIDIA hardware) */
export const NVIDIA_BRAND: ProviderBrand = {
  label: "NVIDIA · Local",
  Icon: NvidiaIcon,
  accentColor: "#76B900",
  isLocal: true,
};

/** AMD-specific brand for local GPU inference (ollama on AMD hardware) */
export const AMD_BRAND: ProviderBrand = {
  label: "AMD · Local",
  Icon: AmdIcon,
  accentColor: "#ED1C24",
  isLocal: true,
};

export interface AcceleratorBadge {
  label: string;
  Icon: ComponentType<IconProps>;
  /** CSS color string for the badge icon tint */
  color: string;
}

/**
 * Resolve the accelerator badge to render alongside a local-inference
 * provider logo. Precedence:
 *   1. Explicit provider.accelerator_vendor (user choice)
 *   2. Detected host GPU vendor (when "nvidia" or "amd")
 *   3. None
 */
export function getAcceleratorBadge(
  providerType: string | null,
  acceleratorVendor: AcceleratorVendor | null | undefined,
  hostGpuVendor: string | null | undefined
): AcceleratorBadge | null {
  if (providerType !== "ollama") return null;

  const resolved =
    acceleratorVendor ??
    (hostGpuVendor?.toLowerCase() === "nvidia"
      ? "nvidia"
      : hostGpuVendor?.toLowerCase() === "amd"
        ? "amd"
        : null);

  if (resolved === "nvidia") {
    return {
      label: "NVIDIA",
      Icon: NvidiaIcon,
      color: NVIDIA_BRAND.accentColor,
    };
  }
  if (resolved === "amd") {
    return {
      label: "AMD",
      Icon: AmdIcon,
      color: AMD_BRAND.accentColor,
    };
  }
  return null;
}

/**
 * Look up provider brand metadata by provider_type string.
 * Falls back to a generic provider display if unknown.
 */
export function getProviderBrand(providerType: string | null): ProviderBrand {
  if (!providerType) {
    return {
      label: "Provider",
      Icon: OllamaIcon,
      accentColor: "#94A3B8",
      isLocal: false,
    };
  }
  // Use Object.hasOwn to avoid prototype-chain lookups (e.g. "__proto__",
  // "constructor") returning inherited values that break React.createElement.
  if (Object.hasOwn(PROVIDER_BRANDS, providerType)) {
    return PROVIDER_BRANDS[providerType];
  }
  return {
    label: providerType,
    Icon: OllamaIcon,
    accentColor: "#94A3B8",
    isLocal: false,
  };
}

/**
 * Determine if a provider node should display NVIDIA branding.
 * True when provider is ollama AND the host has NVIDIA GPU.
 */
export function isNvidiaLocalInference(
  providerType: string | null,
  hostGpuVendor: string | null | undefined
): boolean {
  if (providerType !== "ollama") return false;
  return hostGpuVendor?.toLowerCase() === "nvidia";
}
