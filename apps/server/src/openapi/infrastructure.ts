export const infrastructureSpecification = `## Permintaan penyediaan server ATLAS

Mohon disediakan tiga server virtual (VM) untuk lingkungan production dan staging ATLAS dengan spesifikasi berikut.

| Server | CPU | RAM | Penyimpanan | Sistem Operasi |
| --- | ---: | ---: | ---: | --- |
| Production App | 4 vCPU | 16 GB | 200 GB SSD NVMe | Ubuntu Server 24.04 LTS (x86_64) |
| Production DB | 4 vCPU | 8 GB | 250 GB SSD NVMe | Ubuntu Server 24.04 LTS (x86_64) |
| Staging | 2 vCPU | 8 GB | 100 GB SSD NVMe | Ubuntu Server 24.04 LTS (x86_64) |

### Penyimpanan berkas

| Layanan | Kegunaan | Kapasitas awal |
| --- | --- | --- |
| Object Storage (OBS) | Penyimpanan berkas ATLAS | Disesuaikan dengan estimasi volume berkas |
`;
