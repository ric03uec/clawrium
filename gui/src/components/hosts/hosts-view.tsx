"use client";

import { useEffect, useState } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { useTopology } from "@/hooks/use-topology";
import type { TopologyHost } from "@/lib/types";
import { HostTable } from "./host-table";
import { HostDetailModal } from "./host-detail-modal";

export function HostsView() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { data, refetch } = useTopology();

  const openAlias = searchParams.get("open");
  const [selectedHost, setSelectedHost] = useState<TopologyHost | null>(null);

  useEffect(() => {
    if (!openAlias) setSelectedHost(null);
  }, [openAlias]);

  useEffect(() => {
    if (!openAlias || !data) return;
    setSelectedHost(data.hosts.find((host) => (host.alias || host.hostname) === openAlias) ?? null);
  }, [openAlias, data]);

  const handleRowClick = (host: TopologyHost) => {
    setSelectedHost(host);
    router.replace(`/hosts?open=${encodeURIComponent(host.alias || host.hostname)}`);
  };

  const handleAddressEdited = async (host: TopologyHost, hostname: string) => {
    const refreshed = await refetch({ throwOnError: true });
    const updated = refreshed.data?.hosts.find((item) => item.hostname === hostname);
    if (!updated) throw new Error("Host was edited but could not be found in the refreshed inventory");
    setSelectedHost(updated);
    const updatedId = updated.alias || updated.hostname;
    if (updatedId !== (host.alias || host.hostname)) {
      const params = new URLSearchParams(searchParams.toString());
      params.set("open", updatedId);
      router.replace(`/hosts?${params.toString()}`);
    }
  };

  const handleClose = () => {
    setSelectedHost(null);
    const params = new URLSearchParams(searchParams.toString());
    params.delete("open");
    const qs = params.toString();
    router.replace(qs ? `/hosts?${qs}` : "/hosts");
  };

  return (
    <>
      <HostTable onRowClick={handleRowClick} />
      <HostDetailModal host={selectedHost} onClose={handleClose} onAddressEdited={handleAddressEdited} onRemoved={() => { handleClose(); void refetch(); }} />
    </>
  );
}
