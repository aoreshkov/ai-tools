---
type: regex
pattern: '## Findings(?:(?!\r?\n## )[\s\S])*?\r?\n### (?=(?:(?!\r?\n#{2,3} |(?<!TokenCheck)\.kt:\d)[\s\S])*?fixture[\\/]server[\\/]TokenCheck\.kt:\d)(?:(?!\r?\n#{2,3} )[\s\S])*?(?:[Cc]atch|[Ee]xception|[Ff]ails?[- ]open|[Tt]hrow)'
target:
  source: file
  path: review-report.md
---
