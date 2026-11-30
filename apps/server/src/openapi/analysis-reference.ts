import type { OpenAPIObject } from "@nestjs/swagger";

const analysisPaths = {
  "/api/analysis/address": "post",
  "/api/analysis/connection": "post",
  "/api/analysis/address/suggestions": "get",
  "/api/analysis/address/reverse": "get",
  "/api/analysis/terminations": "get",
  "/api/analysis/bulk": "post",
  "/api/analysis/bulk/jobs": "post",
  "/api/analysis/bulk/jobs/{id}": "get",
  "/api/analysis/bulk/jobs/{id}/rows": "get",
  "/api/analysis/bulk/jobs/{id}/map-points": "get",
  "/api/analysis/bulk/jobs/{id}/rows/{row}/expand": "post",
  "/api/analysis/bulk/jobs/{id}/cancel": "post",
} as const;

const guide = [
  "Panduan integrasi server ke server untuk API Analisis ATLAS.",
  "",
  "## Akses dan autentikasi",
  "Kirim API key yang diberikan admin melalui header `X-API-Key`. Simpan key di server aplikasi Anda. Gunakan placeholder saat membagikan contoh request.",
  "",
  "## Analisis satu lokasi",
  "Kirim `POST /api/analysis/address` dengan `Content-Type: application/json`. Contoh isi request:",
  "",
  ' ```json',
  '{"address":"Jl. Sudirman, Jakarta"}',
  ' ```',
  "",
  "Jika koordinat sudah dikonfirmasi, gunakan:",
  "",
  ' ```json',
  '{"coordinates":{"longitude":106.8229,"latitude":-6.2088},"coordinateConfirmed":true}',
  ' ```',
  "",
  "Di Postman, atur header `X-API-Key` ke `{{ANALYSIS_API_KEY}}` dan simpan key pada environment pribadi.",
  "",
  "## Analisis massal",
  "1. Unggah XLSX melalui `POST /api/analysis/bulk/jobs` sebagai `multipart/form-data` dengan field `file`. Di Postman, pilih **Body → form-data**, lalu pilih tipe **File**.",
  "2. Simpan ID job dari respons dan baca progres lewat `GET /api/analysis/bulk/jobs/{id}`.",
  "3. Baca hasil melalui `GET /api/analysis/bulk/jobs/{id}/rows`. Gunakan endpoint `map-points` untuk titik di peta.",
].join("\n");

export function createAnalysisReference(source: OpenAPIObject): OpenAPIObject {
  const paths: OpenAPIObject["paths"] = {};
  for (const [path, method] of Object.entries(analysisPaths)) {
    const operation = source.paths[path]?.[method as "get" | "post"];
    if (operation?.security?.some((scheme) => "AnalysisApiKey" in scheme)) {
      paths[path] = { [method]: { ...operation, security: [{ AnalysisApiKey: [] }] } };
    }
  }

  const schemas: NonNullable<NonNullable<OpenAPIObject["components"]>["schemas"]> = {};
  function includeSchemas(value: unknown) {
    for (const [, name] of JSON.stringify(value).matchAll(/"#\/components\/schemas\/([^"]+)"/gu)) {
      const schema = source.components?.schemas?.[name];
      if (schema && !Object.hasOwn(schemas, name)) {
        schemas[name] = schema;
        includeSchemas(schema);
      }
    }
  }
  includeSchemas(paths);

  return {
    openapi: source.openapi,
    info: { title: "API Analisis ATLAS", version: source.info.version, description: guide },
    servers: [{ url: "/" }],
    paths,
    components: {
      schemas,
      securitySchemes: { AnalysisApiKey: { type: "apiKey", in: "header", name: "X-API-Key" } },
    },
  };
}
