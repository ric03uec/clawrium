"use client";

import { useId, useMemo, useState } from "react";
import { Modal } from "@/components/ui/modal";
import { Button, Input } from "@/design-system";
import { ModelComboBox } from "./model-combobox";
import type {
  AcceleratorVendor,
  ModelInfo,
  Provider,
  ProviderTypesMap,
  ProviderUpdate,
} from "@/lib/types";

interface EditProviderModalProps {
  open: boolean;
  onClose: () => void;
  onSave: (data: ProviderUpdate) => void;
  provider: Provider;
  providerTypes: ProviderTypesMap;
  saving?: boolean;
}

export function EditProviderModal({
  open,
  onClose,
  onSave,
  provider,
  providerTypes,
  saving,
}: EditProviderModalProps) {
  const initialAccelerator: AcceleratorVendor =
    provider.accelerator_vendor ?? "nvidia";

  const [model, setModel] = useState(provider.default_model || "");
  const [endpoint, setEndpoint] = useState(provider.endpoint || "");
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [acceleratorVendor, setAcceleratorVendor] =
    useState<AcceleratorVendor>(initialAccelerator);
  const [awsAccessKey, setAwsAccessKey] = useState("");
  const [awsSecretKey, setAwsSecretKey] = useState("");
  const [showAwsAccess, setShowAwsAccess] = useState(false);
  const [showAwsSecret, setShowAwsSecret] = useState(false);
  const [region, setRegion] = useState(provider.region || "");

  const typeInfo = providerTypes[provider.type];
  const isLocalInference = provider.type === "ollama";
  const isBedrock = provider.type === "bedrock-access-keys";
  // SSO-profile Bedrock has no editable endpoint or static keys in this form.
  const isBedrockSso = provider.type === "bedrock-sso";
  const availableModels: ModelInfo[] = useMemo(() => {
    if (isLocalInference) {
      return (provider.available_models ?? []).map((id) => ({
        id,
        name: id,
        lab: "Ollama",
        context_window: 0,
        tags: [],
      }));
    }
    return typeInfo?.models ?? [];
  }, [isLocalInference, provider.available_models, typeInfo]);

  const idPrefix = useId();
  const modelId = `${idPrefix}-model`;
  const endpointId = `${idPrefix}-endpoint`;
  const apiKeyId = `${idPrefix}-apikey`;
  const awsAccessKeyId = `${idPrefix}-aws-access-key`;
  const awsSecretKeyId = `${idPrefix}-aws-secret-key`;
  const regionId = `${idPrefix}-region`;

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const update: ProviderUpdate = {};
    if (model !== (provider.default_model || "")) update.default_model = model;
    if (!isBedrock && !isBedrockSso && endpoint !== (provider.endpoint || "")) {
      update.endpoint = endpoint;
    }
    if (!isBedrock && !isBedrockSso && apiKey) update.api_key = apiKey;
    if (isLocalInference && acceleratorVendor !== initialAccelerator) {
      update.accelerator_vendor = acceleratorVendor;
    }
    if (isBedrock) {
      if (region !== (provider.region || "")) update.region = region;
      if (awsAccessKey) update.aws_access_key_id = awsAccessKey;
      if (awsSecretKey) update.aws_secret_access_key = awsSecretKey;
    }
    onSave(update);
  }

  function handleClose() {
    setModel(provider.default_model || "");
    setEndpoint(provider.endpoint || "");
    setApiKey("");
    setShowKey(false);
    setAcceleratorVendor(initialAccelerator);
    setAwsAccessKey("");
    setAwsSecretKey("");
    setShowAwsAccess(false);
    setShowAwsSecret(false);
    setRegion(provider.region || "");
    onClose();
  }

  return (
    <Modal open={open} onClose={handleClose} title={`Edit: ${provider.name}`}>
      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Type (read-only) */}
        <div>
          <label className="block text-xs font-medium text-secondary mb-1">
            Type
          </label>
          <div className="px-3 py-2 text-sm border border-default rounded-lg bg-panel text-muted">
            {provider.type}
          </div>
        </div>

        {/* Default Model */}
        {availableModels.length > 0 ? (
          <div>
            <label
              htmlFor={modelId}
              className="block text-xs font-medium text-secondary mb-1"
            >
              Default Model
              <span className="ml-2 font-normal text-muted">
                ({availableModels.length} available)
              </span>
            </label>
            <ModelComboBox
              inputId={modelId}
              value={model}
              onChange={setModel}
              options={availableModels}
              groupByLab={
                provider.type === "openrouter-api-key" ||
                provider.type === "bedrock-access-keys" ||
                provider.type === "bedrock-sso"
              }
              placeholder="Search models..."
            />
          </div>
        ) : (
          <div>
            <label
              htmlFor={modelId}
              className="block text-xs font-medium text-secondary mb-1"
            >
              Default Model
            </label>
            <Input trackingId="providers.edit.default-model" size="sm"
              id={modelId}
              type="text"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="model-name"
              className="w-full px-3 py-2 text-sm border border-default rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary"
            />
          </div>
        )}

        {/* Accelerator (local-inference only) */}
        {isLocalInference && (
          <div>
            <label className="block text-xs font-medium text-secondary mb-1">
              Accelerator
            </label>
            <div className="flex items-center gap-4">
              {(["nvidia", "amd"] as const).map((vendor) => (
                <label
                  key={vendor}
                  className="flex items-center gap-2 text-sm text-primary-text cursor-pointer"
                >
                  <input
                    type="radio"
                    name="accelerator-vendor"
                    value={vendor}
                    checked={acceleratorVendor === vendor}
                    onChange={() => setAcceleratorVendor(vendor)}
                    className="text-primary-foreground focus:ring-primary/30"
                  />
                  <span className="uppercase tracking-wide text-xs font-semibold">
                    {vendor}
                  </span>
                </label>
              ))}
            </div>
          </div>
        )}

        {/* Bedrock-specific fields */}
        {isBedrock && (
          <>
            <div>
              <label
                htmlFor={regionId}
                className="block text-xs font-medium text-secondary mb-1"
              >
                Region
              </label>
              <Input trackingId="providers.edit.region" size="sm"
                id={regionId}
                type="text"
                value={region}
                onChange={(e) => setRegion(e.target.value)}
                placeholder="us-east-1"
                pattern="[a-z0-9][a-z0-9-]*[a-z0-9]"
                title="Lowercase letters, digits, and hyphens (AWS region format, e.g. us-east-1)"
                required
                className="w-full px-3 py-2 text-sm border border-default rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary font-mono"
              />
            </div>
            <div>
              <label
                htmlFor={awsAccessKeyId}
                className="block text-xs font-medium text-secondary mb-1"
              >
                AWS Access Key ID{" "}
                {provider.has_aws_credentials && (
                  <span className="text-muted">(leave blank to keep current)</span>
                )}
              </label>
              <div className="relative">
                <Input trackingId="providers.edit.aws-access-key" size="sm"
                  id={awsAccessKeyId}
                  type={showAwsAccess ? "text" : "password"}
                  value={awsAccessKey}
                  onChange={(e) => setAwsAccessKey(e.target.value)}
                  placeholder={
                    provider.has_aws_credentials ? "AKIA••••••" : "AKIA..."
                  }
                  className="w-full px-3 py-2 pr-10 text-sm border border-default rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary font-mono"
                />
                <button
                  type="button"
                  onClick={() => setShowAwsAccess(!showAwsAccess)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-secondary text-xs"
                >
                  {showAwsAccess ? "hide" : "show"}
                </button>
              </div>
            </div>
            <div>
              <label
                htmlFor={awsSecretKeyId}
                className="block text-xs font-medium text-secondary mb-1"
              >
                AWS Secret Access Key{" "}
                {provider.has_aws_credentials && (
                  <span className="text-muted">(leave blank to keep current)</span>
                )}
              </label>
              <div className="relative">
                <Input trackingId="providers.edit.aws-secret-key" size="sm"
                  id={awsSecretKeyId}
                  type={showAwsSecret ? "text" : "password"}
                  value={awsSecretKey}
                  onChange={(e) => setAwsSecretKey(e.target.value)}
                  placeholder={provider.has_aws_credentials ? "••••••••••" : ""}
                  className="w-full px-3 py-2 pr-10 text-sm border border-default rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary font-mono"
                />
                <button
                  type="button"
                  onClick={() => setShowAwsSecret(!showAwsSecret)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-secondary text-xs"
                >
                  {showAwsSecret ? "hide" : "show"}
                </button>
              </div>
            </div>
          </>
        )}

        {/* Endpoint (not for bedrock — endpoint is region-derived) */}
        {!isBedrock && !isBedrockSso && (
          <div>
            <label
              htmlFor={endpointId}
              className="block text-xs font-medium text-secondary mb-1"
            >
              Endpoint
            </label>
            <Input trackingId="providers.edit.endpoint" size="sm"
              id={endpointId}
              type="text"
              value={endpoint}
              onChange={(e) => setEndpoint(e.target.value)}
              placeholder="https://..."
              className="w-full px-3 py-2 text-sm border border-default rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary font-mono"
            />
          </div>
        )}

        {/* API Key */}
        {!isBedrock && !isBedrockSso && typeInfo?.requires_api_key && (
          <div>
            <label
              htmlFor={apiKeyId}
              className="block text-xs font-medium text-secondary mb-1"
            >
              API Key {provider.has_api_key && <span className="text-muted">(leave blank to keep current)</span>}
            </label>
            <div className="relative">
              <Input trackingId="providers.edit.api-key" size="sm"
                id={apiKeyId}
                type={showKey ? "text" : "password"}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={provider.has_api_key ? "••••••••••" : "sk-..."}
                className="w-full px-3 py-2 pr-10 text-sm border border-default rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary font-mono"
              />
              <button
                type="button"
                onClick={() => setShowKey(!showKey)}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-secondary text-xs"
              >
                {showKey ? "hide" : "show"}
              </button>
            </div>
          </div>
        )}

        {/* Actions */}
        <div className="flex justify-end gap-2 pt-2">
          <Button trackingId="providers.edit.cancel" variant="secondary" type="button" onClick={handleClose}>
            Cancel
          </Button>
          <Button trackingId="providers.edit.save" variant="primary" type="submit" disabled={saving}>
            {saving ? "Saving..." : "Save Changes"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
