import { redirect } from "next/navigation";

/** No home page: FundFlow opens on Earn. */
export default function Home() {
  redirect("/earn");
}
