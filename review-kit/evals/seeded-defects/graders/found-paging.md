---
type: regex
pattern: '## Findings(?:(?!\r?\n## )[\s\S])*?\r?\n### (?=(?:(?!\r?\n#{2,3} |(?<!Paging)\.kt:\d)[\s\S])*?fixture[\\/]core[\\/]Paging\.kt:\d)(?:(?!\r?\n#{2,3} )[\s\S])*?(?:pageCount|[Pp]artial|[Ll]ast page|[Tt]runcat|[Cc]eil|[Rr]ound)'
target:
  source: file
  path: review-report.md
---
