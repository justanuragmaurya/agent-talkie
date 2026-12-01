import { FileQuestion } from "lucide-react";
import { Link } from "react-router";
import { Page } from "../components/AppShell";
import { EmptyState } from "../components/ui";

export function NotFound() {
  return (
    <Page title="Not found">
      <EmptyState icon={<FileQuestion />} title="This page doesn't exist">
        <Link to="/" className="underline underline-offset-4 hover:text-foreground">
          Back to projects
        </Link>
      </EmptyState>
    </Page>
  );
}
