const { transformSync } = require("esbuild");
module.exports = {
  process(source, file) {
    return transformSync(source, { loader: "ts", target: "es2022", format: "esm", sourcefile: file, sourcemap: "inline" });
  },
};
