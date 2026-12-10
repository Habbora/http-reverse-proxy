"use server";

import { revalidatePath } from "next/cache";
import { ZodError } from "zod";
import {
  createProxyRoute,
  deleteProxyRoute,
  listProxyRoutes,
  updateProxyRoute,
} from "@/lib/proxy/proxy.service";
import { CreateProxyRouteInput, UpdateProxyRouteInput, type ProxyRoute, type SaveRouteResult } from "@/lib/proxy/types";

export async function listRoutesAction() {
  return listProxyRoutes();
}

function routeFields(formData: FormData) {
  const field = (name: string) => formData.has(name) ? String(formData.get(name)).trim() : undefined;
  return {
    proxyName: field("proxyName"),
    targetUrl: field("targetUrl"),
    rewriteLinks: field("rewriteLinks") === undefined ? undefined : field("rewriteLinks") === "true",
    precompressedAssets: field("precompressedAssets") === undefined ? undefined : field("precompressedAssets") === "true",
    originAliases: field("originAliases")?.split(/\r?\n/).map(line => line.trim()).filter(Boolean),
  };
}

async function saveRoute(save: () => Promise<ProxyRoute>): Promise<SaveRouteResult> {
  try {
    const route = await save();
    revalidatePath("/proxy");
    return { ok: true, route };
  } catch (error) {
    if (error instanceof ZodError) {
      return { ok: false, error: error.issues[0]?.message ?? "Confira os campos da rota." };
    }
    const status = error instanceof Error && "status" in error ? Number(error.status) : undefined;
    if (status === 409) return { ok: false, error: "Já existe uma rota com esse nome." };
    if (status === 400 || status === 422) return { ok: false, error: `A API recusou os dados da rota (HTTP ${status}). Confira os campos.` };
    return { ok: false, error: status ? `Erro ao salvar a rota (HTTP ${status}).` : "Não foi possível salvar a rota. Tente novamente." };
  }
}

export async function createRouteAction(formData: FormData) {
  return saveRoute(() => createProxyRoute(CreateProxyRouteInput.parse(routeFields(formData))));
}

export async function updateRouteAction(id: string, formData: FormData) {
  return saveRoute(() => updateProxyRoute(id, UpdateProxyRouteInput.parse(routeFields(formData))));
}

export async function deleteRouteAction(id: string) {
  const deleted = await deleteProxyRoute(id)
  revalidatePath("/proxy")
  return deleted
}

export async function updateActiveAction(id: string, isActive: boolean) {
  const raw = { isActive }
  const parsed = UpdateProxyRouteInput.parse(raw)
  const updated = await updateProxyRoute(id, parsed)
  revalidatePath("/proxy")
  return updated;
}
