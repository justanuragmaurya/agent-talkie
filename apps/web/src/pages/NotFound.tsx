import { Link } from "react-router";

export function NotFound() {
  return (
    <div className="py-16 text-center">
      <p className="text-lg font-medium">Page not found</p>
      <Link to="/" className="mt-2 inline-block text-sm text-indigo-600 hover:underline">
        Back to projects
      </Link>
    </div>
  );
}
