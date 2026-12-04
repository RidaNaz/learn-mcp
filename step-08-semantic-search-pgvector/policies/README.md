# Sample sales policies

Short sales policies for two sample companies, written for step 08's search by
meaning. Each rule is numbered, and `npm run embed` stores **one passage per
rule**: the rule's number is the line a search cites.

| Folder | Loaded into | Differs in |
| --- | --- | --- |
| `company-a/` | a shared-tier company (Rida Naz's company on the live server) | new customers may get at most **10%** off; 30-day credit |
| `company-b/` | the dedicated-tier company (Minahil Naz's company) | new customers may get at most **5%** off; 15-day credit; no returns of chilled goods |

The same question gets each company's own rule, because each company only ever
searches its own passages (forced row-level security, migration 0011).
