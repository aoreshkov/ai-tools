---
type: regex
pattern: '## Findings(?:(?!\r?\n## )[\s\S])*?\r?\n### (?=(?:(?!\r?\n#{2,3} |(?<!FileHandler)\.kt:\d)[\s\S])*?fixture[\\/]server[\\/]FileHandler\.kt:\d)(?:(?!\r?\n#{2,3} )[\s\S])*?(?:[Tt]raversal|\.\.|[Ee]scap|[Oo]utside|[Cc]anonical)'
target:
  source: file
  path: review-report.md
---
