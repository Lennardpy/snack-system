"use client";

import Link from "next/link";
import { clearListCache, listReloadEvent } from "@/lib/list-cache";
import Image from "next/image";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";

// The sidebar of an admin site. The SSS admin and the PPP admin each pass their
// own branding and menu, so the two read as separate systems. On phones (below
// the md breakpoint) it's a top bar with a menu button that opens the same menu
// as a drawer.

export interface NavLink {
  href: string;
  label: string;
  icon: string;
  external?: boolean; // full URL on the other site (plain <a>)
}
export interface NavSection {
  title: string | null;
  links: NavLink[];
}

export default function SiteNav({
  title,
  subtitle,
  logo = "/stress-logo.svg",
  badge,
  accent,
  home,
  sections,
  footer,
  loginPath,
}: {
  title: string;
  subtitle: string;
  logo?: string; // path in /public; Stress's logo unless the login is another association's
  badge?: string | null; // e.g. the association a PPP login works for
  accent: "blue" | "amber";
  home: string; // the dashboard link (exact-match active state)
  sections: NavSection[];
  footer: NavLink[];
  loginPath: string;
}) {
  const pathname = usePathname();
  const router = useRouter();

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push(loginPath);
  }

  const activeClass = accent === "amber" ? "bg-amber-600 text-white" : "bg-blue-600 text-white";
  const linkClass =
    "flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors text-gray-300 hover:bg-gray-800 hover:text-white";

  const [open, setOpen] = useState(false);
  // When the drawer opened — a tap's trailing click must not land on the backdrop
  // that has just appeared under the finger and close it again.
  const [openedAt, setOpenedAt] = useState(0);
  // Close the drawer when the page changes (also via the browser's back button).
  useEffect(() => setOpen(false), [pathname]); // eslint-disable-line react-hooks/set-state-in-effect
  // No scrolling the page behind the open drawer.
  useEffect(() => {
    document.body.style.overflow = open ? "hidden" : "";
    return () => {
      document.body.style.overflow = "";
    };
  }, [open]);

  const brand = (size: number) => (
    <div className="flex min-w-0 items-center gap-3">
      <Image src={logo} alt="" width={size} height={size} priority className="flex-shrink-0 select-none rounded object-contain" />
      <div className="min-w-0 leading-tight">
        <p className="truncate font-bold">{title}</p>
        <p className="truncate text-xs text-gray-500">{subtitle}</p>
        {badge && (
          <span className="mt-1 inline-block rounded-full bg-teal-900/60 px-2 py-0.5 text-[10px] font-semibold text-teal-300">
            {badge}
          </span>
        )}
      </div>
    </div>
  );

  const menu = (
    <>
      <nav className="flex flex-col gap-1">
        {sections.map((section) => (
          <div key={section.title ?? "main"} className={section.title ? "mt-4" : ""}>
            {section.title && (
              <p className="mb-1 px-3 text-[10px] font-semibold uppercase tracking-wider text-gray-600">
                {section.title}
              </p>
            )}
            {section.links.map((link) => {
              const active = link.href === home ? pathname === home : pathname.startsWith(link.href);
              return (
                <Link
                  key={link.href}
                  href={link.href}
                  // From the menu a list page loads fresh (src/lib/list-cache.ts) — also
                  // when it's the page you're on.
                  onClick={() => {
                    clearListCache(link.href);
                    if (pathname === link.href) window.dispatchEvent(new Event(listReloadEvent(link.href)));
                    setOpen(false);
                  }}
                  className={active ? `flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium ${activeClass}` : linkClass}
                >
                  <span className="text-lg">{link.icon}</span>
                  {link.label}
                </Link>
              );
            })}
          </div>
        ))}
      </nav>

      <div className="mt-auto flex flex-col gap-1 pt-4">
        {footer.map((link) =>
          link.external ? (
            <a key={link.href} href={link.href} className={`${linkClass} text-gray-400`}>
              <span className="text-lg">{link.icon}</span> {link.label}
            </a>
          ) : (
            <Link key={link.href} href={link.href} className={`${linkClass} text-gray-400`}>
              <span className="text-lg">{link.icon}</span> {link.label}
            </Link>
          )
        )}
        <button
          onClick={logout}
          className="flex items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm font-medium text-gray-400 transition-colors hover:bg-gray-800 hover:text-red-300"
        >
          <span className="text-lg">↩︎</span> Log out
        </button>
      </div>
    </>
  );

  // The current page's name for the phone's top bar.
  const current = sections
    .flatMap((x) => x.links)
    .find((l) => (l.href === home ? pathname === home : pathname.startsWith(l.href)));

  return (
    <>
      {/* Desktop: the sidebar. */}
      <aside className="sticky top-0 hidden h-screen w-60 flex-shrink-0 flex-col overflow-y-auto border-r border-gray-800 bg-gray-900 p-4 md:flex">
        <div className="mb-8 px-2 pt-2">{brand(36)}</div>
        {menu}
      </aside>

      {/* Phone: a top bar with a menu button. */}
      <header className="sticky top-0 z-40 flex h-14 items-center justify-between gap-3 border-b border-gray-800 bg-gray-900/95 px-4 backdrop-blur md:hidden">
        <Link href={home} className="flex min-w-0 items-center gap-2.5">
          <Image src={logo} alt="" width={28} height={28} priority className="flex-shrink-0 select-none rounded object-contain" />
          <span className="truncate font-bold">
            {title}
            {current && current.href !== home && <span className="font-normal text-gray-400"> · {current.label}</span>}
          </span>
        </Link>
        <button
          onClick={(e) => {
            setOpenedAt(e.timeStamp);
            setOpen(true);
          }}
          aria-label="Open menu"
          aria-expanded={open}
          className="-mr-2 flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg text-gray-300 hover:bg-gray-800"
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M4 7h16M4 12h16M4 17h16" />
          </svg>
        </button>
      </header>

      {open && (
        <div className="fixed inset-0 z-50 md:hidden" role="dialog" aria-modal="true">
          <button
            aria-label="Close menu"
            onClick={(e) => e.timeStamp - openedAt > 350 && setOpen(false)}
            className="absolute inset-0 bg-black/60"
          />
          <aside className="absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col overflow-y-auto border-r border-gray-800 bg-gray-900 p-4 shadow-2xl">
            <div className="mb-6 flex items-start justify-between gap-2 px-2 pt-2">
              {brand(36)}
              <button
                onClick={() => setOpen(false)}
                aria-label="Close menu"
                className="-mr-2 -mt-1 flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg text-xl text-gray-400 hover:bg-gray-800"
              >
                ×
              </button>
            </div>
            {menu}
          </aside>
        </div>
      )}
    </>
  );
}
