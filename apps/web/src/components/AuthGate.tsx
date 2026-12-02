import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";
import { ApiError, api, apiClient } from "../lib/api";

type User = {
  id: string;
  name: string;
  email: string;
  role: "ADMIN" | "PRESALES";
};

function Login() {
  const queryClient = useQueryClient();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [retryAt, setRetryAt] = useState(0);
  const [now, setNow] = useState(Date.now);
  const remaining = Math.max(0, Math.ceil((retryAt - now) / 1000));
  useEffect(() => {
    if (!remaining) return;
    const timer = window.setTimeout(() => setNow(Date.now()), 1000);
    return () => window.clearTimeout(timer);
  }, [now, remaining]);

  async function signIn(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loading || Date.now() < retryAt) return;
    setError("");
    setShowPassword(false);
    setLoading(true);
    const form = new FormData(event.currentTarget);
    try {
      await apiClient.post("/auth/sign-in/email", {
        email: form.get("email"),
        password: form.get("password"),
      });
      await queryClient.invalidateQueries({ queryKey: ["me"] });
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 429) {
        const startedAt = Date.now();
        setNow(startedAt);
        setRetryAt(startedAt + (cause.retryAfterSeconds ?? 60) * 1000);
      } else {
        setError(cause instanceof Error ? cause.message : "Tidak dapat masuk.");
      }
    } finally {
      setLoading(false);
    }
  }
  return (
    <main className="auth-screen">
      <section className="auth-card">
        <span className="auth-corporate-logo">
          <img
            alt="Sinergy Networks"
            className="corporate-logo"
            height="60"
            src="/sinergy-networks-brd.png"
            width="230"
          />
          <img
            alt=""
            aria-hidden="true"
            className="auth-logo-wordmark"
            height="60"
            src="/sinergy-networks-brd.png"
            width="230"
          />
        </span>
        <h1>Masuk ke ATLAS</h1>
        <p>Gunakan akun organisasi yang telah disiapkan administrator.</p>
        <form onSubmit={signIn}>
          <label className="form-label" htmlFor="email">
            Email
          </label>
          <input
            autoComplete="username"
            className="form-control mb-3"
            id="email"
            name="email"
            required
            type="email"
          />
          <label className="form-label" htmlFor="password">
            Kata sandi
          </label>
          <div className="input-group mb-3">
            <input
              autoComplete="current-password"
              className="form-control"
              id="password"
              name="password"
              required
              type={showPassword ? "text" : "password"}
            />
            <button
              aria-controls="password"
              aria-label={showPassword ? "Sembunyikan kata sandi" : "Tampilkan kata sandi"}
              className="btn btn-outline-secondary"
              onClick={() => setShowPassword((visible) => !visible)}
              type="button"
            >
              <i aria-hidden="true" className={showPassword ? "bi bi-eye-slash" : "bi bi-eye"} />
            </button>
          </div>
          {error && <div className="alert alert-danger" role="alert">{error}</div>}
          {remaining > 0 && (
            <div className="alert alert-warning">
              <span role="status">Terlalu banyak percobaan masuk. Coba lagi dalam </span>
              <strong role="timer">{remaining} detik</strong>.
            </div>
          )}
          <button
            className="btn btn-outline-primary atlas-secondary-action w-100 justify-content-center"
            disabled={loading || remaining > 0}
            type="submit"
          >
            {loading ? "Memeriksa..." : "Masuk"}
          </button>
        </form>
      </section>
    </main>
  );
}

export function AuthGate({ children }: { children: ReactNode }) {
  const { data, isPending, isError } = useQuery({
    queryKey: ["me"],
    queryFn: () => api<User>("/me"),
    retry: false,
  });
  if (isPending) {
    return (
      <main className="auth-screen">
        <div
          aria-label="Memuat sesi"
          className="spinner-border text-primary"
          role="status"
        />
      </main>
    );
  }
  if (isError || !data) {
    return <Login />;
  }
  return children;
}
