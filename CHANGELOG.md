# Changelog

## 1.4.1

### Fixed

- `verify_list` never creates the same list twice. After a cut connection it used to be sent again, although the API could already have received it. The answer now says to call `list_bulk_jobs` before trying again.

## 1.4.0

### Added

- `verify_file`: verifies every address of a local .csv or .txt file as one bulk job. Duplicates are removed. A missing file, an empty file or a file with no address costs nothing.
- `export_results`: writes every result of a finished job to a new CSV file. It never overwrites a file.
- `get_bulk_job`: `offset`, `limit` (1 to 1000) and `band` (safe, avoid or judgement), and `next_offset` in the answer. Every row of a list can now be read, whatever its size. Calls without them work as before.
- Status `allowlisted`, in the `safe` band: the address is on your own allow list. Free.

### Changed

- The texts say ping instead of credit. Tool names and fields are the same.

## 1.3.0

### Added

- Verdict `risky`, in the `judgement` band: we checked this address, but nothing proves that the mailbox exists or not. Charged like every verdict. Only unknown is free.
- Two facts about catch-all domains in the rows of `verify_email`, `verify_list` and `get_bulk_job`: `catchAllDomain` (`yes`, `no` or `unknown`) and `catchAllResolved` (true when the domain is catch-all and the address still got a clear verdict, valid or invalid).
- Their counts in the answer of `get_bulk_job`: `catchAllResolvedValid` and `catchAllResolvedInvalid`. They are already part of the valid and invalid counts.
- All of these are optional. They are absent for old results: that means "not known", never "no" or 0.

### Changed

- `unknown` now only means that we could not check the address this time, for example because its DNS did not answer. It stays free.
- `catchall` now means that the domain accepts every address and this one could not be confirmed.

### Retired

- Verdict `valid_catchall`: the API no longer returns it, and it is gone from the documentation. There are now 14 verdicts. Old lists that contain it are still read, in the `safe` band.
