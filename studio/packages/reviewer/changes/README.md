# AMO Reviewer：等着发布的改动说明

- 一件事一个文件，叫 `<编号>-<短名>.md`，比如 `R4-28-squad-sidebar.md`、`issue-212-focus-pin.md`。
- 第一行以 `- ` 开头，下面可以带缩进的小条，不写 `## ` 标题。给用户看的，具体、直白。
- 发布时（`npm run release -- reviewer` 或 `auto`）并进旁边的 `CHANGELOG.md`，文件自动删掉。这份 README 不算。
