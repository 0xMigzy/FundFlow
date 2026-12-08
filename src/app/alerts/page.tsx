import type { Metadata } from "next";

import { PageHeading } from "@/components/page-heading";

export const metadata: Metadata = { title: "Alerts" };

export default function AlertsPage() {
  return <PageHeading>Telegram alerts</PageHeading>;
}
