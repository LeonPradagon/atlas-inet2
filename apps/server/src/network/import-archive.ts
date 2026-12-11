import { Readable } from "node:stream";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { NotFoundException, ServiceUnavailableException, StreamableFile } from "@nestjs/common";

function storage() {
  const { OBS_ENDPOINT, OBS_REGION, OBS_BUCKET, OBS_ACCESS_KEY_ID, OBS_SECRET_ACCESS_KEY } = process.env;
  if (!OBS_ENDPOINT || !OBS_REGION || !OBS_BUCKET || !OBS_ACCESS_KEY_ID || !OBS_SECRET_ACCESS_KEY) {
    if (process.env.OBS_REQUIRED !== "true" && ![OBS_ENDPOINT, OBS_REGION, OBS_BUCKET, OBS_ACCESS_KEY_ID, OBS_SECRET_ACCESS_KEY].some(Boolean)) {
      return undefined;
    }
    throw new ServiceUnavailableException("Konfigurasi arsip OBS belum lengkap.");
  }
  if (!OBS_ENDPOINT.startsWith("https://")) {
    throw new ServiceUnavailableException("Endpoint OBS harus menggunakan HTTPS.");
  }
  const client = new S3Client({
    endpoint: OBS_ENDPOINT,
    region: OBS_REGION,
    credentials: { accessKeyId: OBS_ACCESS_KEY_ID, secretAccessKey: OBS_SECRET_ACCESS_KEY },
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
  client.middlewareStack.add((next) => async (args) => {
    const request = args.request as { headers: Record<string, string> };
    request.headers["x-amz-content-sha256"] = "UNSIGNED-PAYLOAD";
    return next(args);
  }, { step: "build" });
  return { client, bucket: OBS_BUCKET };
}

export async function archiveImport(id: string, buffer: Buffer) {
  const obs = storage();
  if (!obs) return undefined;
  const key = `network-imports/${id}`;
  try {
    await obs.client.send(new PutObjectCommand({
      Bucket: obs.bucket,
      Key: key,
      Body: buffer,
      ContentType: "application/octet-stream",
    }), { abortSignal: AbortSignal.timeout(60_000) });
    return key;
  } catch {
    throw new ServiceUnavailableException("File asli gagal disimpan ke OBS. Coba impor kembali.");
  } finally {
    obs.client.destroy();
  }
}

export async function downloadImportArchive(key: string, fileName: string) {
  const obs = storage();
  if (!obs) throw new ServiceUnavailableException("Arsip OBS belum dikonfigurasi.");
  try {
    const object = await obs.client.send(new GetObjectCommand({
      Bucket: obs.bucket,
      Key: key,
    }), { abortSignal: AbortSignal.timeout(60_000) });
    if (!(object.Body instanceof Readable)) {
      throw new Error("OBS response is missing a readable body");
    }
    object.Body.once("close", () => obs.client.destroy());
    const encodedName = encodeURIComponent(Buffer.from(fileName).toString("utf8")).replace(
      /['()*]/g, (character) => `%${character.charCodeAt(0).toString(16)}`
    );
    return new StreamableFile(object.Body, {
      type: "application/octet-stream",
      disposition: `attachment; filename*=UTF-8''${encodedName}`,
      length: object.ContentLength,
    });
  } catch (error) {
    obs.client.destroy();
    if (error instanceof Error && error.name === "NoSuchKey") {
      throw new NotFoundException("File asli sudah tidak tersedia.");
    }
    throw new ServiceUnavailableException("File asli belum dapat diunduh dari OBS.");
  }
}
