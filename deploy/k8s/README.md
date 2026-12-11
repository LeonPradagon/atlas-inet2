# ATLAS di Kubernetes

Gunakan [base](base/kustomization.yaml) bersama overlay [staging](overlays/staging/kustomization.yaml) atau [production](overlays/production/kustomization.yaml).

Baca [panduan deployment lengkap](../../apps/server/src/openapi/deployment.md) untuk permintaan cluster, build image, restore data, rollout, dan cutover. Panduan yang sama tampil di Scalar pada /api/reference.

[Monitoring Grafana, Prometheus, dan Blackbox Exporter](monitoring/kustomization.yaml) tersedia sebagai konfigurasi terpisah. Langkah setup dan validasi ada di Scalar.
