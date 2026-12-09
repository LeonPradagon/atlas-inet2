import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Alert, Button, Dropdown } from "antd";
import { useState } from "react";
import { api } from "../lib/api";

export function AccountMenu({
  user,
}: {
  user?: { name: string; email: string; role: string };
}) {
  const [open, setOpen] = useState(false);
  const logout = useMutation({
    mutationFn: () => api("/auth/sign-out", { method: "POST" }),
    onSuccess: () => window.location.reload(),
  });
  return (
    <Dropdown
      className="account-menu"
      trigger={["click"]}
      placement="bottomRight"
      open={open}
      onOpenChange={setOpen}
      menu={{ items: [] }}
      popupRender={() => (
        <div className="account-popover">
          <div className="account-popover-identity">
            <b>{user?.name}</b>
            <small>{user?.email}</small>
          </div>
          <Link className="account-menu-item" onClick={() => setOpen(false)} to="/profil">
            <i className="bi bi-person-circle" />
            <span>Lihat profil<small>Informasi akun dan ubah password</small></span>
          </Link>
          <Button
            type="text"
            className="account-menu-item account-logout"
            disabled={logout.isPending}
            onClick={() => logout.mutate()}
            loading={logout.isPending}
          >
            <i className="bi bi-box-arrow-right" />
            <span>Logout</span>
          </Button>
          {logout.isError && <Alert className="mx-2 mb-2" type="error" showIcon message="Logout gagal. Silakan coba lagi." />}
        </div>
      )}
    >
      <Button aria-label="Menu akun" type="text" className={`user-chip account-menu-trigger ${open ? "account-menu-open" : ""}`}>
        <span className="avatar">{(user?.name ?? "A").slice(0, 2).toUpperCase()}</span>
        <span className="d-none d-sm-block"><b>{user?.name}</b><small>{user?.role}</small></span>
        <i className="bi bi-chevron-down account-chevron" />
      </Button>
    </Dropdown>
  );
}
