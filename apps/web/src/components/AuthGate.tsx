import { Alert, Button, Input, Spin } from "antd";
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
          <Input
            autoComplete="username"
            className="mb-3"
            id="email"
            name="email"
            required
            type="email"
          />
          <label className="form-label" htmlFor="password">
            Kata sandi
          </label>
          <div className="mb-3">
            <Input.Password
              autoComplete="current-password"
              className=""
              id="password"
              name="password"
              required
              visibilityToggle={{ visible: showPassword, onVisibleChange: setShowPassword }}
            />
          </div>
          {error && <Alert className="mb-3" type="error" showIcon message={error} />}
          {remaining > 0 && (
            <Alert className="mb-3" type="warning" showIcon message={<span role="status">Terlalu banyak percobaan masuk. Coba lagi dalam <strong role="timer">{remaining} detik</strong>.</span>} />
          )}
          <Button
            className="atlas-secondary-action w-100 justify-content-center"
            disabled={loading || remaining > 0}
            htmlType="submit"
            loading={loading}
          >
            {loading ? "Memeriksa..." : "Masuk"}
          </Button>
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
        <Spin aria-label="Memuat sesi" size="large" />
      </main>
    );
  }
  if (isError || !data) {
    return <Login />;
  }
  return children;
}
