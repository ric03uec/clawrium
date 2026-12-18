"use client";

import { useId, useState } from "react";
import { Modal } from "@/components/ui/modal";
import { Button, Input } from "@/design-system";
import { ModelComboBox } from "./model-combobox";
import type {
  AcceleratorVendor,
  ProviderTypesMap,
  ProviderCreate,
} from "@/lib/types";

interface AddProviderModalProps {
  open: boolean;
  onClose: () => void;
  onSave: (data: ProviderCreate) => void;
  providerTypes: ProviderTypesMap;
  saving?: boolean;
}

export function AddProviderModal({
  open,
  onClose,
  onSave,
  providerTypes,
  saving,
}: AddProviderModalProps) {
  const [name, setName] = useState("");
  const [type, setType] = useState("");
  const [model, setModel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [acceleratorVendor, setAcceleratorVendor] =
    useState<AcceleratorVendor>("nvidia");
  const [awsAccessKey, setAwsAccessKey] = useState("");
  const [awsSecretKey, setAwsSecretKey] = useState("");
  const [showAwsAccess, setShowAwsAccess] = useState(false);
  const [showAwsSecret, setShowAwsSecret] = useState(false);
  const [region, setRegion] = useState("");

  const idPrefix = useId();
  const nameId = `${idPrefix}-name`;
  const typeId = `${idPrefix}-type`;
  const modelId = `${idPrefix}-model`;
  const apiKeyId = `${idPrefix}-apikey`;
  const endpointId = `${idPrefix}-endpoint`;
  const awsAccessKeyId = `${idPrefix}-aws-access-key`;
  const awsSecretKeyId = `${idPrefix}-aws-secret-key`;
  const regionId = `${idPrefix}-region`;

  const typeInfo = type ? providerTypes[type] : null;
  const availableModels = typeInfo?.models || [];
  const autoEndpoint = typeInfo?.endpoint || "";
  const isBedrock = type === "bedrock-access-keys";
  const defaultRegion = typeInfo?.default_region || "us-east-1";

  function handleTypeChange(newType: string) {
    setType(newType);
    setModel("");
    const info = providerTypes[newType];
    if (info?.endpoint) {
      setEndpoint(info.endpoint);
    } else {
      setEndpoint("");
    }
    if (newType === "bedrock-access-keys") {
      setRegion(info?.default_region || "us-east-1");
      setApiKey("");
    } else {
      setRegion("");
      setAwsAccessKey("");
      setAwsSecretKey("");
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || !type) return;
    if (isBedrock) {
      if (!awsAccessKey || !awsSecretKey) return;
      onSave({
        name: name.trim(),
        type,
        default_model: model || undefined,
        aws_access_key_id: awsAccessKey,
        aws_secret_access_key: awsSecretKey,
        region: (region || defaultRegion).trim() || defaultRegion,
      });
      return;
    }
    onSave({
      name: name.trim(),
      type,
      default_model: model || undefined,
      api_key: apiKey || undefined,
      endpoint: endpoint || autoEndpoint || undefined,
      accelerator_vendor: type === "ollama" ? acceleratorVendor : undefined,
    });
  }

  function handleClose() {
    setName("");
    setType("");
    setModel("");
    setApiKey("");
    setEndpoint("");
    setShowKey(false);
    setAcceleratorVendor("nvidia");
    setAwsAccessKey("");
    setAwsSecretKey("");
    setShowAwsAccess(false);
    setShowAwsSecret(false);
    setRegion("");
    onClose();
  }

  return (
    <Modal open={open} onClose={handleClose} title="Add Provider">
      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Name */}
        <div>
          <label
            htmlFor={nameId}
            className="block text-xs font-medium text-secondary mb-1"
          >
            Provider Name
          </label>
          <Input trackingId="providers.add.name" size="sm"
            id={nameId}
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="my-provider"
            className="w-full px-3 py-2 text-sm border border-default rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary"
            required
          />
        </div>

        {/* Type */}
        <div>
          <label
            htmlFor={typeId}
            className="block text-xs font-medium text-secondary mb-1"
          >
            Type
          </label>
          <select
            id={typeId}
            value={type}
            onChange={(e) => handleTypeChange(e.target.value)}
            className="w-full px-3 py-2 text-sm border border-default rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary"
            required
          >
            <option value="">Select provider type...</option>
            {Object.keys(providerTypes).map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </div>

        {/* Accelerator (local-inference only) */}
        {type === "ollama" && (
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
            <p className="mt-1 text-[11px] text-muted">
              Used by the topology view to display the correct local-GPU brand.
            </p>
          </div>
        )}

        {/* Default Model */}
        {availableModels.length > 0 && (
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
                type === "openrouter-api-key" ||
                type === "bedrock-access-keys" ||
                type === "bedrock-sso"
              }
              placeholder="Search models by id, name, lab, or tag..."
            />
          </div>
        )}

        {/* AWS credentials (bedrock-access-keys) */}
        {isBedrock && (
          <>
            <div>
              <label
                htmlFor={awsAccessKeyId}
                className="block text-xs font-medium text-secondary mb-1"
              >
                AWS Access Key ID
              </label>
              <div className="relative">
                <Input trackingId="providers.add.aws-access-key" size="sm"
                  id={awsAccessKeyId}
                  type={showAwsAccess ? "text" : "password"}
                  value={awsAccessKey}
                  onChange={(e) => setAwsAccessKey(e.target.value)}
                  placeholder="AKIA..."
                  autoComplete="off"
                  className="w-full px-3 py-2 pr-10 text-sm border border-default rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary font-mono"
                  required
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
                AWS Secret Access Key
              </label>
              <div className="relative">
                <Input trackingId="providers.add.aws-secret-key" size="sm"
                  id={awsSecretKeyId}
                  type={showAwsSecret ? "text" : "password"}
                  value={awsSecretKey}
                  onChange={(e) => setAwsSecretKey(e.target.value)}
                  placeholder="••••••••••••••••••••••••"
                  autoComplete="off"
                  className="w-full px-3 py-2 pr-10 text-sm border border-default rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary font-mono"
                  required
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
            <div>
              <label
                htmlFor={regionId}
                className="block text-xs font-medium text-secondary mb-1"
              >
                Region
              </label>
              <Input trackingId="providers.add.region" size="sm"
                id={regionId}
                type="text"
                value={region}
                onChange={(e) => setRegion(e.target.value)}
                placeholder={defaultRegion}
                pattern="[a-z0-9][a-z0-9-]*[a-z0-9]"
                title="Lowercase letters, digits, and hyphens (AWS region format, e.g. us-east-1)"
                className="w-full px-3 py-2 text-sm border border-default rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary font-mono"
              />
              <p className="mt-1 text-[11px] text-muted">
                Free text. Defaults to {defaultRegion}.
              </p>
            </div>
            <div className="text-xs text-muted">
              Endpoint:{" "}
              <span className="font-mono">
                https://bedrock-runtime.{region || defaultRegion}.amazonaws.com
              </span>{" "}
              (auto-configured)
            </div>
          </>
        )}

        {/* API Key */}
        {!isBedrock && typeInfo?.requires_api_key && (
          <div>
            <label
              htmlFor={apiKeyId}
              className="block text-xs font-medium text-secondary mb-1"
            >
              API Key
            </label>
            <div className="relative">
              <Input trackingId="providers.add.api-key" size="sm"
                id={apiKeyId}
                type={showKey ? "text" : "password"}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="sk-..."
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

        {/* Endpoint */}
        {(typeInfo?.requires_endpoint || type === "ollama") && (
          <div>
            <label
              htmlFor={endpointId}
              className="block text-xs font-medium text-secondary mb-1"
            >
              Endpoint
            </label>
            <Input trackingId="providers.add.endpoint" size="sm"
              id={endpointId}
              type="text"
              value={endpoint}
              onChange={(e) => setEndpoint(e.target.value)}
              placeholder="http://192.168.1.10:11434"
              className="w-full px-3 py-2 text-sm border border-default rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary font-mono"
              required={typeInfo?.requires_endpoint}
            />
          </div>
        )}

        {/* Auto-filled endpoint note */}
        {autoEndpoint && !typeInfo?.requires_endpoint && type !== "ollama" && (
          <div className="text-xs text-muted">
            Endpoint: <span className="font-mono">{autoEndpoint}</span> (auto-configured)
          </div>
        )}

        {/* Actions */}
        <div className="flex justify-end gap-2 pt-2">
          <Button trackingId="providers.add.cancel" variant="secondary" type="button" onClick={handleClose}>
            Cancel
          </Button>
          <Button trackingId="providers.add.save" variant="primary" type="submit" disabled={!name.trim() || !type || saving}>
            {saving ? "Saving..." : "Save"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
