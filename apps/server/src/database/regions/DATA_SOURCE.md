# Indonesian administrative region data

- Provinces, regencies/cities, and districts: `provinces.json`, derived from
  `db/wilayah.sql` in <https://github.com/cahyadsn/wilayah>.
- Villages/subdistricts and postal codes: `subdistricts/*.json`, derived from
  `json/wilayah_kodepos.min.json` in <https://github.com/cahyadsn/wilayah_kodepos>.
- Both upstream datasets are MIT licensed. See the adjacent license files.

On 11 December 2026, the bundled files were compared by region code, name,
and postal code against `cahyadsn/wilayah` at `1d4becadb3264f6616475f941a4840877c8f3661`
and `cahyadsn/wilayah_kodepos` at `ba8497156c5cc9bcbfc527f7b8875d403eda2354`.
All 91,599 region codes and 83,762 postal-code entries matched.

The backend migration runner imports these files into PostgreSQL; the frontend
loads region options from the backend API.
