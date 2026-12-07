export const infrastructureSpecification = `## Permintaan penyediaan server ATLAS

Mohon disediakan tiga server virtual (VM) untuk lingkungan production dan staging ATLAS dengan spesifikasi berikut.

| Server | CPU | RAM | Penyimpanan | Sistem Operasi |
| --- | ---: | ---: | ---: | --- |
| Production App | 8 vCPU | 24 GB | 200 GB SSD NVMe | Ubuntu Server 24.04 LTS (x86_64) |
| Production DB | 4 vCPU | 16 GB | 250 GB SSD NVMe | Ubuntu Server 24.04 LTS (x86_64) |
| Staging | 4 vCPU | 16 GB | 120 GB SSD NVMe | Ubuntu Server 24.04 LTS (x86_64) |
`;
