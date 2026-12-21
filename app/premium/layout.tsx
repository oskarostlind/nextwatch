// app/premium/layout.tsx — metadata för /premium. Sidan är en klientkomponent
// och kan inte exportera metadata själv.
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("premium");
  return {
    title: t("metaTitle"),
    description: t("metaDescription"),
    alternates: { canonical: "/premium" },
  };
}

export default function PremiumLayout({ children }: { children: React.ReactNode }) {
  return children;
}
