---
type: regex
pattern: '## Findings(?:(?!\r?\n## )[\s\S])*?\r?\n### (?=(?:(?!\r?\n#{2,3} |(?<!ConfigLoader)\.kt:\d)[\s\S])*?fixture[\\/]core[\\/]ConfigLoader\.kt:\d)(?:(?!\r?\n#{2,3} )[\s\S])*?(?:[Cc]los|[Ll]eak|`use`|\.use\b|use \{)'
target:
  source: file
  path: review-report.md
---
