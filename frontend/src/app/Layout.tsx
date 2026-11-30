import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { Command, LayoutDashboard, LogIn, Menu, X } from "lucide-react";
import { useWorkspaceRole } from "../lib/session";
import Footer from "../components/Footer";
import ThemeToggle from "../components/ThemeToggle";
import { FeedbackHost } from "../components/Feedback";
import { EarnFloater, EarnRibbon } from "../components/Earn";
import { RATE } from "../lib/earn";
const CommandPalette = lazy(() => import("../components/CommandPalette"));
const AmbientEffects = lazy(() => import("../components/AmbientEffects"));
const ImportantMessages = lazy(() => import("../components/ImportantMessages"));
export default function Layout() {
  const { pathname, key: locationKey } = useLocation();
  const initialLocation = useRef(locationKey);
  const shortcut = /Mac|iPhone|iPad/.test(navigator.platform)
    ? "⌘ K"
    : "Ctrl K";
  const workspace = useWorkspaceRole();
  const [palette, setPalette] = useState(false),
    [menu, setMenu] = useState(false);
  const dialog = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const [effects, setEffects] = useState(false);
  useEffect(() => {
    const saveData = (
      navigator as Navigator & { connection?: { saveData?: boolean } }
    ).connection?.saveData;
    if (
      saveData ||
      navigator.hardwareConcurrency <= 2 ||
      matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return;
    const timer = setTimeout(() => setEffects(true), 1600);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  useEffect(() => {
    if (!palette) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const trap = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const controls = [
        ...(dialog.current?.querySelectorAll<HTMLElement>(
          'button, input, a[href], [tabindex="0"]',
        ) || []),
      ].filter(
        (control) =>
          control.tabIndex >= 0 &&
          !control.matches(":disabled") &&
          control.getClientRects().length > 0,
      );
      const first = controls[0],
        last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener("keydown", trap);
    return () => {
      document.removeEventListener("keydown", trap);
      document.body.style.overflow = previousOverflow;
      returnFocus.current?.focus();
    };
  }, [palette]);
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (!palette)
          returnFocus.current = document.activeElement as HTMLElement;
        setPalette((value) => !value);
      }
      if (event.key === "Escape") {
        setPalette(false);
        setMenu(false);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [palette]);
  return (
    <>
      <div inert={palette}>
        <a className="skip-link" href="#main">
          Skip to content
        </a>
        <EarnRibbon />
        <header className="navbar">
          <div className="nav-inner">
            <Link className="brand" to="/">
              <img src="/branding/crest.webp" alt="" width="42" height="42" />
              <span>
                <strong>
                  BUIT <span className="accent">Papers</span>
                </strong>
                <small>BARKATULLAH UNIVERSITY · BHOPAL</small>
              </span>
            </Link>
            <nav
              id="main-navigation"
              className={menu ? "open" : ""}
              aria-label="Main navigation"
            >
              <NavLink to="/papers" onClick={() => setMenu(false)}>
                Question papers
              </NavLink>
              <NavLink to="/notes" onClick={() => setMenu(false)}>
                Short notes
              </NavLink>
              <NavLink to="/syllabus" onClick={() => setMenu(false)}>
                Syllabus
              </NavLink>
              <NavLink to="/contributors" onClick={() => setMenu(false)}>
                Contributors
              </NavLink>
              <NavLink to="/about" onClick={() => setMenu(false)}>
                Our community
              </NavLink>
              <NavLink
                to="/contribute"
                className="nav-earn"
                onClick={() => setMenu(false)}
              >
                Earn ₹{RATE}
              </NavLink>
              <NavLink to="/jobs" onClick={() => setMenu(false)}>
                Jobs &amp; internships
              </NavLink>
              <NavLink
                to={workspace ? `/${workspace}` : "/contributor/login"}
                className="nav-menu-login"
                onClick={() => setMenu(false)}
              >
                {workspace === "admin"
                  ? "Admin panel"
                  : workspace
                    ? "My workspace"
                    : "Contributor login"}
              </NavLink>
            </nav>
            {workspace ? (
              <Link
                className="nav-login nav-workspace"
                to={`/${workspace}`}
                aria-label={
                  workspace === "admin" ? "Admin panel" : "My workspace"
                }
                title={workspace === "admin" ? "Admin panel" : "My workspace"}
                onClick={() => setMenu(false)}
              >
                <LayoutDashboard size={16} aria-hidden />
                <span>
                  {workspace === "admin" ? "Admin panel" : "My workspace"}
                </span>
              </Link>
            ) : (
              <Link
                className="nav-login"
                to="/contributor/login"
                aria-label="Contributor login"
                title="Contributor login"
                onClick={() => setMenu(false)}
              >
                <LogIn size={16} aria-hidden />
                <span>Login</span>
              </Link>
            )}
            <button
              className="palette-trigger"
              onClick={(event) => {
                returnFocus.current = event.currentTarget;
                setMenu(false);
                setPalette(true);
              }}
              aria-keyshortcuts="Control+K Meta+K"
            >
              <Command size={15} />
              <span>Search</span> <kbd>{shortcut}</kbd>
            </button>
            <ThemeToggle />
            <button
              className="mobile-toggle icon-button"
              onClick={() => setMenu((v) => !v)}
              aria-expanded={menu}
              aria-controls="main-navigation"
              aria-label="Toggle navigation"
            >
              {menu ? <X /> : <Menu />}
            </button>
          </div>
        </header>
        <div
          id="main"
          className={`route-content ${locationKey === initialLocation.current ? "" : "route-enter"}`}
          key={pathname}
          tabIndex={-1}
        >
          <Outlet />
        </div>
        <Footer />
      </div>
      <FeedbackHost />
      {workspace === "contributor" && (
        <Suspense fallback={null}>
          <ImportantMessages />
        </Suspense>
      )}
      <EarnFloater />
      {effects && (
        <Suspense fallback={null}>
          <AmbientEffects route={pathname} />
        </Suspense>
      )}
      {palette && (
        <Suspense
          fallback={
            <div className="modal-backdrop">
              <p className="card staff-card" role="status">
                Opening search…
              </p>
            </div>
          }
        >
          <CommandPalette dialog={dialog} onClose={() => setPalette(false)} />
        </Suspense>
      )}
    </>
  );
}
