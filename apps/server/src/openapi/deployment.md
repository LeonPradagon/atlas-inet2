# Panduan deployment ATLAS di Kubernetes

## Setup awal Kubernetes

Gunakan bagian ini untuk menyiapkan cluster terkelola, akses registry, dan koneksi kubectl sebelum deploy ATLAS. Mulai dengan kapasitas pada bagian **Permintaan cluster Kubernetes terkelola** di bawah, lalu siapkan registry dan akses cluster sesuai langkah 1–6. Contoh GKE berlaku jika cluster yang dipilih adalah GKE. Untuk penyedia lain, gunakan kubeconfig dan registry yang diberikan tim infrastruktur.

Bagian ini diadaptasi dari [dokumen k8s Deployment](https://docs.google.com/document/d/1B6TYdXD6rho1PnZnJfFZI6bhDwLFAUVB13kJMldsKgw/edit?tab=t.0#heading=h.vida2r3ow7bf). Nama resource dan nilai pada contoh adalah placeholder. Langkah 7–14 melanjutkan contoh umum deployment, migrasi, dan rilis. Untuk praktik di ATLAS, gunakan manifest dan urutan migrasi pada bagian **Deployment ATLAS** di bawah. Contoh Job migrasi dan HPA di bagian setup belum diterapkan pada backend ATLAS.

### 1. Deployment Flow

~~~text
Push code
  -> CI builds Docker image
  -> CI pushes image to registry
  -> Kubernetes manifests define the app
  -> Argo CD or kubectl applies manifests
  -> Pods run in GKE
  -> Ingress exposes the app
~~~

### 2. What You Need Before Deploy

Prepare these values first:

GCP project ID
GKE cluster name
GKE region or zone
Kubernetes namespace
Container image URL
Domain name
Required environment variables
Required secrets
Database migration command, if any

Example placeholders:

~~~text
PROJECT_ID=my-gcp-project
REGION=asia-southeast2
CLUSTER_NAME=my-gke-cluster
NAMESPACE=my-app
IMAGE=asia-southeast2-docker.pkg.dev/my-gcp-project/my-repo/my-app:main
DOMAIN=app.example.com
~~~

### 3. Recommended Repo Structure

~~~text
.github/workflows/ci.yaml
Dockerfile
k8s/
  base/
    namespace.yaml
    configmap.yaml
    deployment.yaml
    service.yaml
    ingress.yaml
    kustomization.yaml
    secret.example.yaml
  jobs/
    migrate-job.yaml
    kustomization.yaml
  argocd/
    application.yaml
~~~

### 4. CI/CD Job

CI should do this:

checkout code
install dependencies
run tests
build Docker image
login to registry
push Docker image

Minimal GitHub Actions idea:

~~~yaml
name: CI/CD
on:
  push:
    branches:
      - main
jobs:
  docker:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Login to registry
        run: echo "login command here"
      - name: Build image
        run: docker build -t <IMAGE> .
      - name: Push image
        run: docker push <IMAGE>
~~~

Before deploying to Kubernetes, make sure the image is already pushed and accessible by GKE.

### 5. Kubernetes YAML Files

#### Namespace

~~~yaml
apiVersion: v1
kind: Namespace
metadata:
  name: my-app
~~~

#### ConfigMap

Use ConfigMap for non-secret values.

~~~yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: my-app-config
  namespace: my-app
data:
  NODE_ENV: production
  PORT: "3000"
  APP_URL: <https://app.example.com>
~~~

#### Secret

Do not commit real secrets to Git.
Create Secret with command:

~~~text
kubectl create secret generic my-app-secret \
  -n my-app \
  --from-literal=DATABASE_URL='postgres://user:password@host:5432/dbname' \
  --from-literal=APP_SECRET='replace-me'
~~~

Update existing Secret:

~~~text
kubectl create secret generic my-app-secret \
  -n my-app \
  --from-literal=DATABASE_URL='postgres://user:password@host:5432/dbname' \
  --from-literal=APP_SECRET='replace-me' \
  --dry-run=client -o yaml | kubectl apply -f -
~~~

#### Deployment

~~~yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: my-app
  namespace: my-app
spec:
  replicas: 2
  selector:
    matchLabels:
      app: my-app
  template:
    metadata:
      labels:
        app: my-app
    spec:
      containers:
        - name: my-app
          image: asia-southeast2-docker.pkg.dev/my-gcp-project/my-repo/my-app:main
          imagePullPolicy: Always
          ports:
            - name: http
              containerPort: 3000
          envFrom:
            - configMapRef:
                name: my-app-config
            - secretRef:
                name: my-app-secret
          readinessProbe:
            httpGet:
              path: /health
              port: http
          livenessProbe:
            httpGet:
              path: /health
              port: http
~~~

#### Service

~~~yaml
apiVersion: v1
kind: Service
metadata:
  name: my-app
  namespace: my-app
spec:
  type: ClusterIP
  selector:
    app: my-app
  ports:
    - name: http
      port: 80
      targetPort: http
~~~

#### Ingress

~~~yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: my-app
  namespace: my-app
spec:
  rules:
    - host: app.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: my-app
                port:
                  name: http
~~~

#### Kustomization

~~~yaml
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
namespace: my-app
resources:
  - namespace.yaml
  - configmap.yaml
  - deployment.yaml
  - service.yaml
  - ingress.yaml
~~~

### 6. Connect To GKE

Set project:

~~~text
gcloud config set project <PROJECT_ID>
gcloud services enable \
  artifactregistry.googleapis.com \
  container.googleapis.com \
  iamcredentials.googleapis.com \
  sqladmin.googleapis.com
~~~

Get cluster credentials:

~~~text
gcloud container clusters get-credentials <CLUSTER_NAME> \
  --region <REGION> \
  --project <PROJECT_ID>
~~~

Check access:

~~~text
kubectl get nodes
kubectl get namespaces
~~~

Create Artifact Registry repo

~~~text
gcloud artifacts repositories create <REPO_NAME> \
  --repository-format=docker \
  --location=<REGION> \
  --description="Docker images for app"
~~~

Upload Artifact Registry repo

~~~text
gcloud auth configure-docker <REGION>-docker.pkg.dev
IMAGE=<REGION>-docker.pkg.dev/<PROJECT_ID>/<REPO_NAME>/<IMAGE_NAME>:<TAG>
docker build -t $IMAGE .
docker push $IMAGE
~~~

### 7. Manual Deployment With kubectl

Apply manifests:

~~~text
kubectl apply -k k8s/base
~~~

Check resources:

~~~text
kubectl get pods -n <NAMESPACE>
kubectl get svc -n <NAMESPACE>
kubectl get ingress -n <NAMESPACE>
~~~

Watch rollout:

~~~text
kubectl rollout status deployment/<APP_NAME> -n <NAMESPACE>
~~~

Restart deployment:

~~~text
kubectl rollout restart deployment/<APP_NAME> -n <NAMESPACE>
~~~

Check logs:

~~~text
kubectl logs -n <NAMESPACE> deploy/<APP_NAME> --tail=100
kubectl logs -n <NAMESPACE> deploy/<APP_NAME> -f
~~~

Describe broken pod:

~~~text
kubectl describe pod <POD_NAME> -n <NAMESPACE>
~~~

### 8. Deployment With Argo CD

Argo CD Application example:

~~~yaml
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: my-app
  namespace: argocd
spec:
  project: default
  source:
    repoURL: <https://github.com/org/repo.git>
    targetRevision: main
    path: k8s/base
  destination:
    server: <https://kubernetes.default.svc>
    namespace: my-app
  syncPolicy:
    syncOptions:
      - CreateNamespace=true
~~~

Deploy flow with Argo CD:

1. Push code and manifests to GitHub
2. Wait for CI image build to finish
3. Open Argo CD
4. Create or open Application
5. Click Sync
6. Check Pods and Ingress

Argo CD syncs the Kubernetes YAML from Git into the cluster.

### 9. Database Migration Job

If the app needs database migration, create a Job.

~~~yaml
apiVersion: batch/v1
kind: Job
metadata:
  name: my-app-migrate
  namespace: my-app
spec:
  template:
    spec:
      restartPolicy: OnFailure
      containers:
        - name: migrate
          image: asia-southeast2-docker.pkg.dev/my-gcp-project/my-repo/my-app:main
          command: ["npm", "run", "db:migrate"]
          envFrom:
            - configMapRef:
                name: my-app-config
            - secretRef:
                name: my-app-secret
~~~

Run migration:

~~~text
kubectl delete job my-app-migrate -n my-app --ignore-not-found
kubectl apply -f k8s/jobs/migrate-job.yaml
kubectl wait --for=condition=complete job/my-app-migrate -n my-app --timeout=10m
kubectl logs -n my-app job/my-app-migrate
~~~

After migration, restart app if needed:

~~~text
kubectl rollout restart deployment/my-app -n my-app
kubectl rollout status deployment/my-app -n my-app
~~~

### 10. DNS and Public Access

Get Ingress address:

~~~text
kubectl get ingress -n <NAMESPACE>
~~~

Point DNS:

~~~text
app.example.com -> INGRESS_ADDRESS
~~~

Test public access:

~~~text
curl -I <https://app.example.com>
curl <https://app.example.com/health>
~~~

### 11. Version Control

3 versions involved in a Kubernetes deployment:
Code version
This is the Git commit history. Every git push already has a commit SHA.
Image version
This is the Docker image tag. It is usually created inside .github/workflows/ci.yaml.
Deployed version
This is the image tag used by Kubernetes. It is usually set in k8s/base/kustomization.yaml.

~~~text
.github/workflows/ci.yaml     controls what image versions are created
k8s/base/kustomization.yaml   controls what image version is deployed
Argo CD                       watches Git and applies that deployed version
~~~

Recommended production flow:

~~~text
Developer pushes code
-> GitHub Actions builds Docker image using commit SHA
-> GitHub Actions pushes image to Artifact Registry
-> Kubernetes manifest uses that exact commit SHA image
-> Argo CD syncs the manifest from Git
-> Kubernetes deploys that exact image version
~~~

Example in GitHub Actions:

~~~yaml
env:
  IMAGE_TAG: ${{ github.sha }}
~~~

Build and push image:

~~~text
docker build -t asia-southeast2-docker.pkg.dev/PROJECT_ID/REPO_NAME/APP_NAME:${IMAGE_TAG} .
docker push asia-southeast2-docker.pkg.dev/PROJECT_ID/REPO_NAME/APP_NAME:${IMAGE_TAG}
~~~

Set the deployed image version in k8s/base/kustomization.yaml:

~~~yaml
images:
  - name: asia-southeast2-docker.pkg.dev/PROJECT_ID/REPO_NAME/APP_NAME
    newTag: <commit-sha>
~~~

### 12. Auto Scaling

Add a normal Kubernetes hpa.yaml

~~~yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: backend
  namespace: geospatial-inet
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: backend
  minReplicas: 2
  maxReplicas: 5
  metrics:
    - type: Resource
      resource:
        name: cpu
        target:
          type: Utilization
          averageUtilization: 70
~~~

Then add it to k8s/base/kustomization.yaml:

~~~yaml
resources:
  - backend-deployment.yaml
  - backend-service.yaml
  - backend-hpa.yaml
~~~

Deployment must have CPU/memory requests, because HPA calculates usage from that.

~~~yaml
resources:
  requests:
    cpu: 250m
    memory: 256Mi
  limits:
    cpu: 500m
    memory: 512Mi
~~~

### 13. First Deploy Checklist

- [ ] Docker image builds locally or in CI
- [ ] Docker image pushed to registry
- [ ] GKE can pull image
- [ ] Namespace created
- [ ] ConfigMap applied
- [ ] Secret created
- [ ] Deployment applied
- [ ] Service applied
- [ ] Ingress applied
- [ ] Migration job run, if needed
- [ ] Pods are Running and Ready
- [ ] Ingress has address
- [ ] DNS points to Ingress address
- [ ] /health returns OK

### 14. Normal Release Checklist

- [ ] Push/merge to main
- [ ] CI passes
- [ ] Image pushed
- [ ] Argo CD synced or kubectl apply done
- [ ] Migration run if needed
- [ ] Rollout successful
- [ ] Pods Ready
- [ ] Logs clean
- [ ] Public URL works

### Miscellaneous

### Common Debug Commands

Get all main resources:

~~~text
kubectl get pods,svc,ingress,configmap,secret -n <NAMESPACE>
~~~

Check pod events:

~~~text
kubectl describe pod <POD_NAME> -n <NAMESPACE>
~~~

Check previous crash log:

~~~text
kubectl logs <POD_NAME> -n <NAMESPACE> --previous --tail=100
~~~

Check image used by deployment:

~~~text
kubectl get deployment <APP_NAME> -n <NAMESPACE> -o jsonpath='{.spec.template.spec.containers[0].image}'
~~~

Check env references:

~~~text
kubectl describe deployment <APP_NAME> -n <NAMESPACE>
~~~

### Common Errors

#### ImagePullBackOff / ErrImagePull

Usually means:
image name is wrong
tag does not exist
cluster has no permission to pull image
Check:

~~~text
kubectl describe pod <POD_NAME> -n <NAMESPACE>
~~~

#### CreateContainerConfigError

Usually means:
missing Secret
missing ConfigMap
wrong key name in Secret/ConfigMap
Check:

~~~text
kubectl describe pod <POD_NAME> -n <NAMESPACE>
kubectl get secret -n <NAMESPACE>
kubectl get configmap -n <NAMESPACE>
~~~

#### CrashLoopBackOff

App starts, crashes, then Kubernetes restarts it.
Check:

~~~text
kubectl logs <POD_NAME> -n <NAMESPACE> --previous --tail=100
~~~

Common causes:

wrong environment variable
invalid database URL
wrong database password
database unreachable
migration/table missing
app listens on wrong port

#### Ingress has no IP

Check:

~~~text
kubectl describe ingress <INGRESS_NAME> -n <NAMESPACE>
~~~

#### Domain does not work

Check:

~~~text
kubectl get ingress -n <NAMESPACE>
dig +short app.example.com
curl -I <https://app.example.com>
~~~

DNS must point to the Ingress address.

## Deployment ATLAS

### 1. Alur deployment

Commit aplikasi → CI membangun image → registry menyimpan image bertag commit → operator atau Argo CD menerapkan manifest → Ingress melayani trafik HTTPS.

Frontend melayani aplikasi React melalui Nginx. Ingress meneruskan /api ke backend. Backend mengakses PostGIS, Photon, dan GraphHopper lewat Service internal. Dataset dan database berada pada volume persisten.

### 2. Permintaan cluster Kubernetes terkelola

Minta cluster Kubernetes terkelola untuk production dan staging, beserta kapasitas worker berikut sebagai usulan awal. Seluruh komponen ATLAS, termasuk PostGIS, Photon, dan GraphHopper, berjalan di Kubernetes. Tim ATLAS mengelola workload dan data, sementara penyedia Kubernetes mengelola control plane dan tim infrastruktur menyediakan kapasitas worker melalui layanan cluster.

| Lingkungan | Pool worker | Jumlah | vCPU per worker | RAM per worker | SSD per worker |
| --- | --- | ---: | ---: | ---: | ---: |
| Production | Aplikasi dan routing | 1 | 4 | 16 GB | 200 GB |
| Production | Database | 1 | 4 | 8 GB | 250 GB |
| Staging | Seluruh stack | 1 | 2 | 8 GB | 100 GB |

Angka di atas mengikuti acuan spek lama dan dinyatakan sebagai kapasitas worker Kubernetes terkelola. Staging memakai **2 vCPU dan 8 GB RAM** dengan database sendiri dan memakai Photon serta GraphHopper production melalui jaringan privat. Pantau pemakaian RAM dan CPU bila monitoring juga dijalankan di staging.

Jika memakai dua pool production terpisah, atur penempatan pod PostGIS ke pool database dan layanan aplikasi serta routing ke pool aplikasi. Overlay bawaan belum mengikat pod ke pool tertentu. Tiap layanan data masih memakai satu replika, sehingga pembagian ini belum menyediakan failover.

| Volume | PVC awal di manifest | Kebutuhan |
| --- | ---: | --- |
| PostGIS | 20 GiB | SSD persisten, snapshot, dan backup database |
| Photon | 50 GiB | Dataset geocoding dan JAR |
| GraphHopper | 20 GiB | PBF, graph cache, dan ruang kerja untuk rebuild |

Kapasitas PVC terpisah dari disk sistem worker. Ukur data sumber, pertumbuhan, dan ruang kerja impor sebelum menentukan ukuran akhir. GraphHopper meminta RAM 5 GiB dengan limit 6 GiB. Photon meminta 1536 MiB dengan limit 2 GiB. Sisakan memori untuk PostgreSQL, backend, Ingress, dan komponen cluster.

**Object Storage (OBS) wajib disediakan** untuk backup di luar cluster. Gunakan bucket privat untuk dump PostGIS berkala dan dump final sebelum cutover. Simpan juga salinan dataset atau artefak provider yang diperlukan untuk pemulihan. Tentukan kapasitas OBS berdasarkan ukuran backup, frekuensi, dan masa retensi. PVC tetap digunakan untuk data aktif.

### 3. Prasyarat

- Siapkan cluster dan namespace per lingkungan, StorageClass dengan dukungan snapshot, registry dan akses pull, DNS, Ingress controller, serta sertifikat TLS.
- Siapkan akses operator ke cluster dan registry. Untuk GKE, minta project ID, nama cluster, serta zona atau region. Untuk cluster lain, gunakan kubeconfig yang diberikan operator.
- Siapkan backup PostGIS dalam format custom, salinan dataset Photon, serta PBF dan cache GraphHopper yang cocok dengan konfigurasi.
- Siapkan bucket OBS privat, kredensial untuk proses backup dan restore, serta kebijakan retensi. Unggah dump PostGIS sebelum cutover, lalu uji unduh dan restore dari OBS ke database staging sebelum mengalihkan trafik production.
- Tentukan domain, kelas Ingress, nama Secret TLS, tag image, dan jadwal cutover. Atur Ingress untuk upload 60 MB dan timeout analisis hingga 180 detik sesuai controller yang dipakai.

### 4. Struktur repo dan fungsi manifest

| Berkas | Fungsi |
| --- | --- |
| deploy/k8s/base/ | Deployment, Service, PVC, Ingress, dan ConfigMap bersama |
| deploy/k8s/overlays/staging/ | Namespace atlas-staging, image, domain, dan konfigurasi autentikasi staging |
| deploy/k8s/overlays/production/ | Namespace atlas-production, image, domain, dan konfigurasi autentikasi production |
| deploy/k8s/base/graphhopper-config.yml | Profil routing dan lokasi cache. Samakan dengan deploy/graphhopper.yml selama VM masih dipakai. |
| apps/web/Dockerfile.production | Build image frontend |
| apps/server/Dockerfile.production | Build image backend |

Gunakan ConfigMap untuk Nginx dan profil GraphHopper. Gunakan Secret atlas-postgis untuk POSTGRES_DB, POSTGRES_USER, dan POSTGRES_PASSWORD. Gunakan Secret atlas-backend untuk DATABASE_URL, BETTER_AUTH_SECRET, dan ANALYSIS_API_KEY bila tersedia. DATABASE_URL memakai host postgis dan port 5432. Jika password berisi karakter khusus, lakukan URL encoding pada bagian password.

### 5. Build dan push image

Jalankan dari root repo setelah masuk ke registry. Contoh memakai shell POSIX.

~~~sh
REGISTRY=registry.example.com/atlas
TAG=$(git rev-parse --short HEAD)
docker build -f apps/web/Dockerfile.production -t "$REGISTRY/frontend:$TAG" apps/web
docker build -f apps/server/Dockerfile.production -t "$REGISTRY/backend:$TAG" apps/server
docker push "$REGISTRY/frontend:$TAG"
docker push "$REGISTRY/backend:$TAG"
~~~

Pada CI, jalankan langkah yang sama dengan kredensial registry dari penyimpanan Secret CI. Catat tag atau digest kedua image dalam konfigurasi rilis. Pisahkan build image dari rollout production agar deployment tidak memakai sumber daya worker untuk kompilasi.

### 6. Hubungkan kubectl

Jika cluster memakai GKE, gunakan perintah berikut setelah login ke gcloud. Isi region atau ganti dengan --zone untuk cluster zonal.

~~~sh
gcloud container clusters get-credentials CLUSTER --region REGION --project PROJECT
kubectl config current-context
kubectl get nodes
~~~

Pastikan context dan kapasitas worker sesuai lingkungan tujuan sebelum menerapkan manifest.

### 7. Siapkan namespace, Secret, dan manifest

Pilih overlay staging atau production. Isi newName jika registry berbeda dan ganti newTag dengan tag image dari langkah 5. Sesuaikan domain dan Secret TLS di patch Ingress serta origin HTTPS di patch backend. Sesuaikan IngressClass dan kapasitas PVC dengan cluster. Jika registry privat, siapkan imagePullSecrets untuk kedua Deployment. Buat namespace atlas-staging atau atlas-production, lalu sediakan kedua Secret aplikasi dan Secret TLS di namespace tersebut sebelum apply.

Untuk staging, tambahkan GEOCODER_URL dan ROUTING_URL ke Secret atlas-backend. Isinya harus berupa URL privat Photon dan GraphHopper production yang dapat dijangkau pod staging. Jika kedua namespace ada di cluster yang sama, gunakan DNS Service lintas namespace, misalnya http://photon.atlas-production.svc:2322 dan http://graphhopper.atlas-production.svc:8989. Jika beda cluster, gunakan endpoint privat lintas cluster. Batasi akses jaringan ke workload yang perlu dan pastikan ROUTING_URL mendukung profil motorcycle. DATABASE_URL tetap menunjuk database staging.

### 8. Restore data dan jalankan aplikasi

Jalankan dari root repo. Contoh memakai staging. Untuk production, ganti kedua variabel dengan overlay production dan namespace atlas-production. Pastikan namespace dan Secret dari langkah 7 sudah tersedia.

~~~sh
OVERLAY=deploy/k8s/overlays/staging
NAMESPACE=atlas-staging
kubectl kustomize "$OVERLAY"
kubectl apply -k "$OVERLAY" -l atlas-bootstrap=data
~~~

Label atlas-bootstrap=data menerapkan PostGIS dan PVC yang dipakai overlay. Staging hanya membuat PVC PostGIS. Production juga membuat PVC Photon dan GraphHopper. Jalankan aplikasi setelah data selesai dipulihkan.

- PostGIS. Ambil dump database VM dengan pg_dump --format=custom. Setelah deployment postgis siap, restore ke database target yang masih kosong. Contoh dari shell POSIX, dengan kredensial dari Secret di pod:

  ```sh
  kubectl -n "$NAMESPACE" rollout status deployment/postgis
  kubectl -n "$NAMESPACE" exec -i deployment/postgis -- sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" pg_restore --exit-on-error --no-owner --no-privileges -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < atlas.dump
  ```

- Khusus production, siapkan Photon dan GraphHopper. Pasang masing-masing PVC atlas-photon dan atlas-graphhopper ke pod sementara di /data, lalu salin isi direktori provider production ke PVC yang sesuai memakai kubectl cp atau pipeline tar melalui kubectl exec. Gunakan salinan dataset yang konsisten dan tunggu pod provider benar-benar berhenti sebelum menulis ke PVC. Photon memerlukan photon-1.3.0.jar dan photon_data/. GraphHopper memerlukan graphhopper-web-11.0.jar, java-latest.osm.pbf, serta graph-cache-ftth-motorcycle/ yang cocok dengan deploy/graphhopper.yml. Jika cache tidak disalin, GraphHopper akan membangun ulang graf dari PBF. Hapus pod sementara agar volume bisa dipasang kembali oleh deployment.

```sh
kubectl apply -k "$OVERLAY"
# Khusus namespace production, cek kedua provider berikut.
kubectl -n "$NAMESPACE" rollout status deployment/photon --timeout=10m
kubectl -n "$NAMESPACE" rollout status deployment/graphhopper --timeout=30m
# Kedua lingkungan.
kubectl -n "$NAMESPACE" rollout status deployment/backend
kubectl -n "$NAMESPACE" rollout status deployment/frontend
```

Backend menjalankan migrasi saat startup. Gunakan satu replika selama proses migrasi ini masih melekat pada startup. Cek respons JSON /api/health berstatus ok, lalu uji login, peta, impor, dan analisis alamat pada salinan data. Untuk cutover production, hentikan penulisan ke database VM sebelum dump terakhir, restore dump tersebut ke database target kosong, dan alihkan trafik setelah tes berhasil. Simpan dump final dan data VM untuk rollback. Setelah cluster menerima penulisan, rencanakan sinkronisasi data sebelum mengembalikan trafik ke VM.

### 9. Deploy dengan Argo CD

Jika memakai Argo CD, simpan manifest yang telah disesuaikan di repo konfigurasi per lingkungan. Arahkan source path Argo CD ke overlay staging atau production. Sediakan Secret dan TLS sebelum sinkronisasi. Kustomize membuat ConfigMap GraphHopper. Pada instalasi pertama, selesaikan bootstrap dan pemulihan data sebelum melakukan sinkronisasi penuh. Gunakan satu jalur pengelolaan rollout per lingkungan agar perubahan manual tidak ditimpa oleh rekonsiliasi Argo CD.

### 10. DNS, validasi, dan rilis berikutnya

1. Arahkan DNS staging ke alamat Ingress dan cek sertifikat. Pastikan halaman aplikasi dan /api/health berjalan melalui hostname yang sama.
2. Uji login, akses dashboard, buka Peta Jaringan, impor KMZ/XLSX, dan jalankan analisis alamat. Validasi GraphHopper untuk profil mobil serta fallback motor. Bandingkan jumlah paket, aset, dan booking antara database asal dan hasil restore.
3. Untuk rilis berikutnya, catat digest lama, rilis kedua image, periksa apakah ada migrasi, lalu pantau rollout dan jalankan cek yang sama. Untuk perubahan aplikasi, gunakan tag rilis sebelumnya jika skema database masih kompatibel.
4. Ukur CPU, memori, waktu startup, dan latensi. Frontend bisa ditambah replika setelah beban terukur. Tambahkan replika backend setelah migrasi dipisahkan dari startup dan kompatibilitas rolling update diverifikasi. PVC ReadWriteOnce dan satu replika per layanan data belum menyediakan HA.

### 11. Diagnosis

~~~sh
kubectl -n "$NAMESPACE" get pods,pvc,svc,ingress
kubectl -n "$NAMESPACE" get events --sort-by=.lastTimestamp
kubectl -n "$NAMESPACE" logs deployment/backend --tail=100
kubectl -n "$NAMESPACE" logs deployment/graphhopper --tail=100
~~~

| Gejala | Yang diperiksa |
| --- | --- |
| ImagePullBackOff | Tag image dan kredensial registry |
| CreateContainerConfigError | Secret dan ConfigMap di namespace yang benar |
| Pod Pending | Event scheduler, RAM node dan StorageClass/PVC |
| GraphHopper restart atau OOMKilled | Limit RAM, ukuran PBF, dan kecocokan cache |
| Health degraded | Status DB, Photon, dan routing secara terpisah |
| Ingress tanpa IP atau TLS gagal | IngressClass, alamat controller, DNS, dan Secret TLS |


### 12. Monitoring dengan Grafana

Grafana menampilkan dashboard **ATLAS Uptime** dan aturan alert. Prometheus menyimpan hasil probe selama 15 hari, selama kapasitas PVC mencukupi. Blackbox Exporter mengecek HTTPS publik, backend, Photon, dan GraphHopper. Probe backend memeriksa status agregat JSON di akhir respons, sehingga HTTP 200 dengan status degraded tetap dianggap gagal. Status PostGIS tercakup di cek backend. Probe publik dijalankan dari cluster dan menggunakan hostname Ingress.

1. Pilih namespace ATLAS yang sudah berjalan. Di deploy/k8s/monitoring/prometheus.yml, sesuaikan target HTTPS dengan domain lingkungan tersebut. Di staging, ganti dua target provider internal dengan URL privat provider production (path /status untuk Photon dan /health untuk GraphHopper). Gunakan konfigurasi terpisah untuk tiap lingkungan jika memantau staging dan production bersamaan.
2. Buat Secret atlas-grafana dengan key admin-password di namespace tersebut, melalui secret manager atau contoh berikut. File password harus berisi hanya nilai password tanpa newline. Siapkan StorageClass untuk PVC Prometheus (10 GiB) dan Grafana (2 GiB).
3. Render dan terapkan manifest. Dashboard, datasource, dan aturan alert dipasang saat Grafana mulai.

~~~sh
NAMESPACE=atlas-staging
kubectl -n "$NAMESPACE" create secret generic atlas-grafana --from-file=admin-password=/path/ke/file-password
kubectl kustomize deploy/k8s/monitoring
kubectl -n "$NAMESPACE" apply -k deploy/k8s/monitoring
kubectl -n "$NAMESPACE" rollout status deployment/atlas-blackbox
kubectl -n "$NAMESPACE" rollout status deployment/atlas-prometheus
kubectl -n "$NAMESPACE" rollout status deployment/atlas-grafana
kubectl -n "$NAMESPACE" port-forward svc/atlas-grafana 3001:3000
~~~

4. Buka http://localhost:3001, login sebagai admin, lalu buka folder ATLAS. Pastikan keempat target muncul dengan nilai probe 1 saat sehat dan grafik durasi terisi.
5. Buka **Alerting → Contact points** dan buat penerima sesuai kanal tim. Gunakan tombol Test. Buat notification policy dengan matcher application=atlas yang menuju penerima tersebut. Aturan ATLAS memicu alert setelah probe gagal selama dua menit. Pastikan kebijakan default juga mengarahkan alert error/no-data dari datasource ke kanal yang dipantau.
6. Dengan Kuma tetap aktif, uji di staging dengan mengubah satu target sementara ke port yang keliru, terapkan ulang Kustomize, lalu amati probe 0, alert Firing, dan notifikasi yang masuk. Kembalikan target, terapkan ulang, lalu cek probe kembali 1 dan notifikasi pemulihan. Pastikan monitor dan kanal notifikasi yang dipakai tim tercakup sebelum memensiunkan Kuma.

Ketiga Service monitoring bersifat internal. Port-forward dipakai untuk setup awal. Untuk akses bersama, gunakan jalur privat atau Ingress internal dengan autentikasi tim. Jika perlu mendeteksi cluster mati total, tempatkan probe dan alert publik tambahan di luar cluster.

Referensi: [Konfigurasi Grafana Alerting](https://grafana.com/docs/grafana/latest/alerting/set-up/provision-alerting-resources/file-provisioning/) dan [konfigurasi Blackbox Exporter](https://github.com/prometheus/blackbox_exporter/blob/master/CONFIGURATION.md).


### 13. Arsip file impor dan backup di OBS

ATLAS menyimpan file asli KML, KMZ, dan XLSX impor jaringan di bucket OBS privat. Hasil impor tetap berada di PostGIS. Riwayat impor menampilkan tombol **Unduh file asli** untuk arsip yang tersedia. Pengguna harus memiliki sesi ATLAS yang sah dan peran ADMIN atau PRESALES. Impor lama yang belum diarsipkan tetap terlihat tanpa tombol unduh.

1. Sediakan bucket arsip privat per lingkungan. Untuk Huawei OBS, pilih endpoint HTTPS regional yang mendukung S3 Signature V4. Gunakan nama bucket yang sesuai untuk akses HTTPS virtual-hosted.
2. Tambahkan variabel berikut ke Secret atlas-backend di namespace tujuan. Untuk Docker Compose, gunakan env file server. Image backend memerlukan koneksi HTTPS keluar ke OBS.

| Key | Nilai |
| --- | --- |
| OBS_ENDPOINT | URL HTTPS endpoint regional tanpa nama bucket atau path |
| OBS_REGION | Kode region bucket |
| OBS_BUCKET | Nama bucket arsip impor |
| OBS_ACCESS_KEY_ID | Access key backend untuk bucket arsip |
| OBS_SECRET_ACCESS_KEY | Secret key yang sesuai |

3. Beri backend izin PutObject dan GetObject pada prefix network-imports/ saja. Terapkan Secret lewat secret manager atau pipeline dan restart Deployment backend agar nilai baru masuk ke pod. Kubernetes mengatur OBS_REQUIRED=true. Impor baru gagal sebelum menyimpan aset jika arsip tidak bisa ditulis. Untuk pengembangan lokal, OBS boleh kosong jika OBS_REQUIRED=false.
4. Uji di staging dengan satu KMZ dan satu XLSX. Dari Peta Jaringan → Riwayat proses impor, unduh file asli dan bandingkan checksum dengan file unggahan. Jika transaksi database gagal setelah unggahan OBS berhasil, objek dapat tersisa tanpa catatan impor. Periksa objek tersebut sebelum menghapusnya melalui proses operasional.
5. Gunakan bucket OBS backup dengan akses terpisah untuk dump PostGIS berkala dan sebelum cutover. Unggah dump dari proses backup tim infrastruktur, atur retensi bucket, dan uji restore ke database staging. Kredensial backend untuk arsip impor tidak perlu memiliki akses bucket backup.

[Persyaratan Signature V4 Huawei OBS](https://support.huaweicloud.com/obs_faq/obs_faq_0274.html).
