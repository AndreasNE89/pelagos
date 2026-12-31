# Pelagos Workspace Rules

- **Mandatory post-change review**: After completing any code, simulation, shader, audio, scenario, or UI change in Pelagos — and before committing, pushing, or reporting the task done — ALWAYS read and execute the `pelagos-post-review` skill (`.agents/skills/pelagos-post-review/SKILL.md`).
- **Keep Pelagos fast and self-contained**: Avoid external runtime dependencies, keep simulation/render hot loops allocation-free, and preserve `PLG1:` DNA and `WorldSnapshotV1` backward compatibility.
- **Verification before shipping**: Never claim completion or push without green `npm test`, green `npm run build`, and (for UI/visual/interactive changes) a 0-error live browser verification pass.
