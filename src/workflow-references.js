const path = require("node:path");
function movedPath(value, oldPath, newPath) {
  if (typeof value !== "string") return value;
  return value === oldPath || value.startsWith(oldPath + "/") ? newPath + value.slice(oldPath.length) : value;
}
function remapReferences(state, oldPath, newPath, vaultRoot) {
  const move = (p) => movedPath(p, oldPath, newPath);
  const absolute = (p) => {
    if (!vaultRoot || typeof p !== "string") return p;
    const old = path.join(vaultRoot, oldPath).replace(/\\/g, "/"), value = p.replace(/\\/g, "/");
    return value === old || value.startsWith(old + "/") ? path.join(vaultRoot, newPath) + p.slice(old.length) : p;
  };
  for (const options of [state.options, ...(state.templates || []).map((t) => t.options), ...(state.schedules || []).map((s) => s.options), ...(state.queue || []).map((j) => j.options)]) if (options) {
    if (options.notePaths) options.notePaths = options.notePaths.map(move);
    if (options.projectRoot) options.projectRoot = move(options.projectRoot);
  }
  if (state.projectOutputFolders) state.projectOutputFolders = Object.fromEntries(Object.entries(state.projectOutputFolders).map(([k, v]) => [move(k), absolute(move(v))]));
  for (const key of ["workRoot", "projectRoot", "imageDatabasePath", "textDatabasePath", "assetCatalogPath"]) if (state[key]) state[key] = move(state[key]);
  if (state.textOptions?.workflowPath) state.textOptions.workflowPath = move(state.textOptions.workflowPath);
  for (const job of state.queue || []) {
    if (job.outputPath) job.outputPath = absolute(job.outputPath);
    if (job.imagePaths) job.imagePaths = job.imagePaths.map(absolute);
    if (job.assetIndexPaths) job.assetIndexPaths = job.assetIndexPaths.map(move);
    for (const key of ["textResultFolder", "textSummary"]) if (job[key]) job[key] = move(job[key]);
    if (job.sources) {
      for (const key of ["workflowPath", "knowledgePath"]) if (job.sources[key]) job.sources[key] = move(job.sources[key]);
    }
    if (job.textOptions?.workflowPath) job.textOptions.workflowPath = move(job.textOptions.workflowPath);
    for (const group of job.textGroups || []) {
      group.path = move(group.path);
      group.casePaths = group.casePaths.map(move);
    }
  }
}
function repairPaths(paths, files) {
  return paths.map((p) => {
    if (files.some((f) => f.path === p)) return p;
    const matches = files.filter((f) => f.path.split("/").pop() === p.split("/").pop());
    return matches.length === 1 ? matches[0].path : p;
  });
}
function updateFolderFilters(value, expression) {
  if (typeof value === "string") return value.replace(/file\.inFolder\("[^"\n]*"\)/g, expression);
  if (Array.isArray(value)) return value.map((v) => updateFolderFilters(v, expression));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, updateFolderFilters(v, expression)]));
  return value;
}
module.exports = { remapReferences, repairPaths, updateFolderFilters };
