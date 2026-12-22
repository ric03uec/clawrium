"use client";

import { FormEvent, useEffect, useState } from "react";
import { PreviewShell } from "@/app/_components/preview-shell";
import { PageHeader } from "@/design-system/page-header";
import { Card } from "@/design-system/card";
import { Button } from "@/design-system/button";
import { Field } from "@/design-system/field";
import { Input } from "@/design-system/input";
import { Textarea } from "@/design-system/textarea";

type Sandbox = { name:string; identifier:string; description:string; labels:Record<string,string>; max_install_count:number; user:string; key_fingerprint:string; hosts:{name:string;state:string}[] };
function message(r: Response) { return r.json().then((x) => x.error || "Request failed.").catch(() => "Request failed."); }
export default function SandboxesPage() {
 const [items,setItems]=useState<Sandbox[]>([]); const [selected,setSelected]=useState<Sandbox|null>(null); const [name,setName]=useState("");const [description,setDescription]=useState("");const [labels,setLabels]=useState("");const [maximum,setMaximum]=useState("");const [notice,setNotice]=useState("");const [busy,setBusy]=useState(false);
 const refresh=async()=>{const r=await fetch("/api/sandboxes",{credentials:"same-origin",cache:"no-store"});if(r.ok){const x=await r.json();setItems(x.sandboxes||[]);}};
 useEffect(()=>{refresh();},[]);
 async function create(e:FormEvent){e.preventDefault();setBusy(true);setNotice("");let parsed:Record<string,string>={};try{if(labels.trim())parsed=JSON.parse(labels);const body:any={name,description,labels:parsed};if(maximum.trim())body.max_install_count=Number(maximum);const r=await fetch("/api/sandboxes",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});if(!r.ok)throw new Error(await message(r));const x=await r.json();setSelected(x.sandbox);setName("");setDescription("");setLabels("");setMaximum("");setNotice("Sandbox created.");await refresh();}catch(err){setNotice(err instanceof Error?err.message:"Unable to create sandbox.");}finally{setBusy(false)}}
 async function describe(ref:string){const r=await fetch(`/api/sandboxes/${encodeURIComponent(ref)}`,{credentials:"same-origin",cache:"no-store"});if(!r.ok){setNotice(await message(r));return};const x=await r.json();setSelected(x.sandbox);}
 return <PreviewShell title="Sandboxes" subtitle="Configuration" active="/sandboxes"><PageHeader trackingId="sandboxes.page-header" eyebrow="Linux user spaces" title="Sandboxes" description="Create a sandbox once, then install it on hosts later." />
 <Card trackingId="sandboxes.create"><form onSubmit={create}><Field trackingId="sandboxes.name" label="Name" htmlFor="sandbox-name"><Input id="sandbox-name" trackingId="sandboxes.name.input" value={name} onChange={e=>setName(e.target.value)} required /></Field><Field trackingId="sandboxes.description" label="Description" htmlFor="sandbox-description"><Textarea id="sandbox-description" trackingId="sandboxes.description.input" value={description} onChange={e=>setDescription(e.target.value)} /></Field><Field trackingId="sandboxes.labels" label="Labels (JSON object)" htmlFor="sandbox-labels"><Input id="sandbox-labels" trackingId="sandboxes.labels.input" value={labels} onChange={e=>setLabels(e.target.value)} placeholder={'{"team":"platform"}'} /></Field><Field trackingId="sandboxes.maximum" label="Max install count" htmlFor="sandbox-maximum"><Input id="sandbox-maximum" trackingId="sandboxes.maximum.input" type="number" min="1" value={maximum} onChange={e=>setMaximum(e.target.value)} placeholder="Uses system default" /></Field>{notice&&<p role="alert">{notice}</p>}<Button trackingId="sandboxes.create.button" type="submit" disabled={busy}>{busy?"Creating…":"Create sandbox"}</Button></form></Card>
 <Card trackingId="sandboxes.list"><h2>Sandboxes</h2>{items.length===0?<p>No sandboxes yet.</p>:<ul>{items.map(x=><li key={x.identifier}><button type="button" onClick={()=>describe(x.identifier)}>{x.name}</button> — {x.identifier} · {x.hosts.length} hosts · max {x.max_install_count}</li>)}</ul>}</Card>
 {selected&&<Card trackingId="sandboxes.detail"><h2>{selected.name}</h2><p>{selected.description||"No description."}</p><p>Identifier: {selected.identifier}</p><p>User on hosts: {selected.user}</p><p>Key fingerprint: {selected.key_fingerprint}</p><p>Max install count: {selected.max_install_count}</p><p>Labels: {Object.entries(selected.labels||{}).map(([k,v])=>`${k}=${v}`).join(", ")||"none"}</p><p>Hosts: {selected.hosts.map(h=>`${h.name} (${h.state})`).join(", ")||"none"}</p></Card>}</PreviewShell>
}
