import type { NetworkAsset } from "../../lib/api";

export function cableAssetLabel({ name, attributes }: {
  name: NetworkAsset["name"];
  attributes?: NetworkAsset["attributes"];
}): string {
  for (const value of [attributes?.ID_Aset, attributes?.["ID Aset"]]) {
    if (typeof value !== "string" && typeof value !== "number") continue;
    const id = String(value).trim();
    if (id && !/^[—–-]+$/u.test(id)) return id;
  }
  return String(attributes?.name ?? name);
}

export function assetDetailTitle(
  asset: Pick<NetworkAsset, "assetType" | "attributes" | "name">
): string {
  return asset.assetType === "segment" ? cableAssetLabel(asset) : String(asset.attributes?.name ?? asset.name);
}
