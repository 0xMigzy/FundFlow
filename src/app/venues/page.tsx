import type { Metadata } from "next";

import { PageHeading } from "@/components/page-heading";

export const metadata: Metadata = { title: "Venues" };

export default function VenuesPage() {
  return <PageHeading>Venue settings</PageHeading>;
}
