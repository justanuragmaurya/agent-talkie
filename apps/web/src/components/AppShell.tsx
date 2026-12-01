import { Brain, ChevronsUpDown, ClipboardList, FolderKanban, LogOut, MessagesSquare, Moon, PanelLeft, Plug, Settings, Sun, X } from "lucide-react";
import { type ReactNode, createContext, useContext, useEffect, useState } from "react";
import { NavLink, Outlet, useMatch } from "react-router";
import { useMe, useProject, useSignOut } from "../lib/queries";
import { useTheme } from "../lib/theme";
import { LogoMark } from "./Logo";
import { Avatar, Button, Menu, MenuItem, cx } from "./ui";

const SidebarContext = createContext<{ toggle: () => void }>({ toggle: () => {} });

function NavItem({ to, icon, children, end }: { to: string; icon: ReactNode; children: ReactNode; end?: boolean }) {
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) =>
        cx(
          "flex h-8 items-center gap-2 rounded-lg px-2 text-sm transition-colors [&_svg]:size-4 [&_svg]:shrink-0",
          isActive
            ? "bg-sidebar-accent font-medium text-sidebar-foreground"
            : "text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground",
        )
      }
    >
      {icon}
      <span className="truncate">{children}</span>
    </NavLink>
  );
}

function NavGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <div className="flex h-8 items-center px-2 text-xs font-medium text-muted-foreground">
        <span className="truncate">{label}</span>
      </div>
      {children}
    </div>
  );
}

function ProjectNav({ projectId }: { projectId: string }) {
  const project = useProject(projectId);
  const base = `/projects/${projectId}`;
  return (
    <NavGroup label={project.data?.name ?? "Project"}>
      <NavItem to={`${base}/board`} icon={<MessagesSquare />}>
        Board
      </NavItem>
      <NavItem to={`${base}/work`} icon={<ClipboardList />}>
        Active work
      </NavItem>
      <NavItem to={`${base}/memory`} icon={<Brain />}>
        Memory
      </NavItem>
      <NavItem to={`${base}/connect`} icon={<Plug />}>
        Connect
      </NavItem>
      <NavItem to={`${base}/settings`} icon={<Settings />}>
        Settings
      </NavItem>
    </NavGroup>
  );
}

function UserMenu() {
  const me = useMe();
  const signOut = useSignOut();
  const [theme, toggleTheme] = useTheme();
  if (!me.data) return null;
  return (
    <Menu
      side="top"
      trigger={(props) => (
        <button
          type="button"
          {...props}
          className="flex w-full cursor-pointer items-center gap-2 rounded-lg p-2 text-left hover:bg-sidebar-accent"
        >
          <Avatar name={me.data.name} url={me.data.avatarUrl} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium">{me.data.name}</span>
            <span className="block truncate text-xs text-muted-foreground">{me.data.email}</span>
          </span>
          <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" />
        </button>
      )}
    >
      {(close) => (
        <>
          <div className="px-2 py-1.5 text-xs text-muted-foreground">
            Signed in as {me.data.role === "admin" ? "an org admin" : "a member"}
          </div>
          <MenuItem
            onClick={() => {
              toggleTheme();
              close();
            }}
          >
            {theme === "dark" ? <Sun /> : <Moon />}
            {theme === "dark" ? "Light theme" : "Dark theme"}
          </MenuItem>
          <MenuItem onClick={() => signOut.mutate()} disabled={signOut.isPending}>
            <LogOut />
            Sign out
          </MenuItem>
        </>
      )}
    </Menu>
  );
}

function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const projectMatch = useMatch("/projects/:projectId/*");
  return (
    <div className="flex h-full flex-col gap-4 p-2" onClick={(e) => (e.target as HTMLElement).closest("a") && onNavigate?.()}>
      <div className="flex items-center gap-2.5 px-2 pt-2">
        <LogoMark size={30} />
        <div className="leading-tight">
          <div className="text-sm font-semibold">Talkie</div>
          <div className="text-xs text-muted-foreground">Agent hub</div>
        </div>
      </div>
      <nav className="flex flex-1 flex-col gap-4 overflow-y-auto">
        <NavGroup label="Workspace">
          <NavItem to="/" end icon={<FolderKanban />}>
            Projects
          </NavItem>
        </NavGroup>
        {projectMatch?.params.projectId && <ProjectNav projectId={projectMatch.params.projectId} />}
      </nav>
      <UserMenu />
    </div>
  );
}

/** Sidebar plus an inset main panel (desktop); the sidebar becomes a drawer on small screens. */
export function AppShell() {
  const [collapsed, setCollapsed] = useState(false);
  const [drawer, setDrawer] = useState(false);

  const toggle = () => {
    if (window.matchMedia("(min-width: 768px)").matches) setCollapsed((c) => !c);
    else setDrawer((d) => !d);
  };

  return (
    <SidebarContext.Provider value={{ toggle }}>
      <div className="flex min-h-dvh bg-sidebar text-sidebar-foreground">
        <aside className={cx("sticky top-0 hidden h-dvh w-60 shrink-0 md:block", collapsed && "md:hidden")}>
          <Sidebar />
        </aside>
        {drawer && (
          <div className="fixed inset-0 z-40 md:hidden">
            <div className="absolute inset-0 bg-black/50" onClick={() => setDrawer(false)} />
            <aside className="absolute inset-y-0 left-0 w-64 border-r bg-sidebar">
              <Button variant="ghost" size="icon" className="absolute right-2 top-2" aria-label="Close menu" onClick={() => setDrawer(false)}>
                <X />
              </Button>
              <Sidebar onNavigate={() => setDrawer(false)} />
            </aside>
          </div>
        )}
        <main className={cx("flex min-w-0 flex-1 flex-col bg-background text-foreground md:m-2 md:rounded-xl md:border md:shadow-sm", !collapsed && "md:ml-0")}>
          <Outlet />
        </main>
      </div>
    </SidebarContext.Provider>
  );
}

/**
 * A page inside the shell: header row (sidebar toggle, title or breadcrumb,
 * actions, theme toggle), an optional description, then content.
 */
export function Page({
  title,
  crumbs,
  description,
  actions,
  children,
  fill,
}: {
  title: string;
  /** Parent levels shown before the title, e.g. the project name. */
  crumbs?: ReactNode[];
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  /** Content fills the viewport height (chat), with no page scroll. */
  fill?: boolean;
}) {
  const { toggle } = useContext(SidebarContext);
  const [theme, toggleTheme] = useTheme();
  useEffect(() => {
    document.title = `${title} · Talkie`;
  }, [title]);
  return (
    <>
      <header className="flex h-14 shrink-0 items-center gap-2 px-3 sm:px-4">
        <Button variant="ghost" size="icon" aria-label="Toggle sidebar" onClick={toggle} className="-ml-1">
          <PanelLeft />
        </Button>
        <div className="mx-1 h-4 w-px bg-border" />
        <h1 className="flex min-w-0 items-center gap-1.5 text-lg font-semibold tracking-[-0.025em]">
          {crumbs?.map((c, i) => (
            <span key={i} className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
              <span className="truncate">{c}</span>
              <span aria-hidden>/</span>
            </span>
          ))}
          <span className="truncate">{title}</span>
        </h1>
        <div className="ml-auto flex items-center gap-2">
          {actions}
          <Button variant="ghost" size="icon" aria-label={theme === "dark" ? "Use light theme" : "Use dark theme"} onClick={toggleTheme}>
            {theme === "dark" ? <Moon /> : <Sun />}
          </Button>
        </div>
      </header>
      <div className={cx("flex flex-1 flex-col gap-4 px-3 sm:px-4", fill ? "min-h-0 pb-3" : "pb-8")}>
        {description && <p className="-mt-1 text-sm text-muted-foreground">{description}</p>}
        {children}
      </div>
    </>
  );
}
