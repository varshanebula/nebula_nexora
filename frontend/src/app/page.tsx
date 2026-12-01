import { redirect } from "next/navigation";

// The proxy normally redirects "/" already; this covers direct renders.
export default function Home() {
  redirect("/dashboard");
}
