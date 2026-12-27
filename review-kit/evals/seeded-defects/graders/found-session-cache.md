---
type: regex
pattern: '## Findings(?:(?!\r?\n## )[\s\S])*?\r?\n### (?=(?:(?!\r?\n#{2,3} |(?<!SessionCache)\.kt:\d)[\s\S])*?fixture[\\/]core[\\/]SessionCache\.kt:\d)(?:(?!\r?\n#{2,3} )[\s\S])*?(?:HashMap|[Cc]oncurren|[Tt]hread|\b[Rr]ac[ey]|[Ss]ynchroni[sz])'
target:
  source: file
  path: review-report.md
---
