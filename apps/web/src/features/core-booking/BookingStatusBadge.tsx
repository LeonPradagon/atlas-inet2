import type { Booking } from "../../lib/api";
import { Tag } from "antd";

export type BookingDisplayStatus = Booking["status"] | "Needs Verification";

export function bookingDisplayStatus(booking: Pick<Booking, "status" | "pathRequest">): BookingDisplayStatus {
  return booking.status === "Waiting List" && booking.pathRequest?.needsVerification
    ? "Needs Verification" : booking.status;
}

export function BookingStatusBadge({ status }: { status: BookingDisplayStatus }) {
  return <Tag className="booking-status-tag" color={bookingStatusColor(status)} icon={<i aria-hidden="true" className={`bi ${bookingStatusIcon(status)}`} />}>{bookingStatusLabel(status)}</Tag>;
}

export function bookingStatusLabel(status: BookingDisplayStatus) {
  return {
    "Pending Approval": "Menunggu Persetujuan",
    Booked: "Aktif",
    Used: "Terpakai",
    "Waiting List": "Waiting List",
    "Needs Verification": "Perlu Verifikasi Sambungan Core",
    Rejected: "Ditolak",
    Released: "Dilepas",
    Expired: "Kedaluwarsa",
  }[status];
}

function bookingStatusColor(status: BookingDisplayStatus) {
  return {
    "Pending Approval": "processing",
    Booked: "success",
    Used: "success",
    "Waiting List": "warning",
    "Needs Verification": "processing",
    Rejected: "error",
    Released: "default",
    Expired: "default",
  }[status];
}

function bookingStatusIcon(status: BookingDisplayStatus) {
  return {
    "Pending Approval": "bi-hourglass-split",
    Booked: "bi-check-circle-fill",
    Used: "bi-check-circle-fill",
    "Waiting List": "bi-clock-fill",
    "Needs Verification": "bi-search",
    Rejected: "bi-x-circle-fill",
    Released: "bi-arrow-counterclockwise",
    Expired: "bi-calendar-x",
  }[status];
}
