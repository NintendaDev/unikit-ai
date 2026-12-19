# Sample

Run `unity wait ready --project-path "<project>"` first, then `unity command --wait --timeout 900 test run --mode editor --filter 'A.B' --async-tests true`.

```bash
unity command scene open --path Scenes/A --save true --project-path "<project>"   # saves first
unity command scene get_hierarchy --root Main --depth 1
UNITY_PROJECT_PATH="<project>" unity status --until-ready --timeout 60
unity command <group> <name> --<parameter> <value>
unity close "<project>" --discard
```

Wrong on purpose: `unity command scene opn --path X`, `unity command test status --detial failures`, `unity wait ready --forever`, `unity frobnicate`.
