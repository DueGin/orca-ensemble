// The project the start dialog picks first: the one the focused workspace belongs to.
import { holdsPath } from "../../shared/path-compare";
import type { AppState, ProjectView } from "../../shared/views";

/** The project of the focused workspace (by id, else the one whose folder holds it), else one of its name, else the first. */
export function projectOfFocus(projects: ProjectView[], focused: AppState["focused"]): ProjectView | undefined {
  const own = focused?.projectId ? projects.find((project) => project.id === focused.projectId) : undefined;
  if (own) return own;
  const path = focused?.path;
  return (path ? projects.find((project) => holdsPath(project.path, path)) : undefined) ?? projects.find((project) => project.name === focused?.name) ?? projects[0];
}
