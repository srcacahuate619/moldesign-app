# Auditoría y Remediación de Identidad: `curated_targets.csv` y `target_aliases.json`

**Fecha:** 2026-12-22  
**Rama:** `feat/evaluacion-ux-1.0.4`  
**Manifiesto de catálogo:** [`docs/catalog_versions/identidad-csv-aliases-2026-12-22.json`](../catalog_versions/identidad-csv-aliases-2026-12-22.json)  
**Pruebas guardianas:** [`backend/tests/test_identidad_csv_y_aliases.py`](../../backend/tests/test_identidad_csv_y_aliases.py) · [`backend/tests/test_catalog_phase1.py`](../../backend/tests/test_catalog_phase1.py)

---

## 1. Hallazgo y alcance medido

Una alerta externa señaló que **55 de las 80 dianas de `curated_targets.csv`** llevaban un nombre que no correspondía a su depósito PDB (por ejemplo, `6CM4` figuraba como `mu-Opioid Receptor` siendo el receptor humano de dopamina D2 `DRD2_HUMAN`).

La verificación directa contra los registros `TITLE`, `COMPND` y `DBREF` de los 80 archivos PDB locales (`data/targets/*.pdb.gz`) confirmó el hallazgo y su causa raíz exacta:

1. **`curated_targets.json` (381 receptores — fuente principal de la app de escritorio):** ya había sido corregido mediante `backend/scripts/data/pdb_overrides.json` (donde constaban las 58 discrepancias originales de nombre) y **0 de sus 381 entradas tenían el nombre de otra proteína**.
2. **`curated_targets.csv` (80 filas — catálogo legado en raíz y fallback de sembrado):** nunca recibió esa reclasificación masiva. En `audit-phase-1-2026-09-24` únicamente se corrigieron 3 de las 58 filas (`3PP0`, `6MVW`, `1SO2`), dejando **exactamente 55 de 80 filas (68,75 %) con el nombre de otra proteína**. Además presentaba **12 cadenas** (incluyendo `7DFL` apuntando a cadena `B` = subunidad Gβ en vez de `R` = H1R, y `6WHA` apuntando a `C` = Gβ en vez de `A` = 5-HT2A), **39 familias** y **12 cajas/centros** (8 desplazados entre 10,25 y 34,07 Å) desfasados respecto a `curated_targets.json`.
3. **`backend/scripts/build_target_aliases.py` y `backend/data/target_aliases.json`:** el generador leía `curated_targets.csv` como prioridad #1, contenía **49 de 79 claves erróneas** en `TARGET_ALIASES_ES` (46 heredadas del CSV + 3 adicionales: `6B3J` = GLP-1R etiquetado como serotonina, `6MVW` = NavAb como `nav1.5` y `1SO2` = PDE3B como `pde3a`), y buscaba únicamente archivos `*.pdb` (no `*.pdb.gz`), lo que impedía regenerarlo sobre el árbol actual. Como consecuencia, **`backend/data/target_aliases.json` tenía 57 entradas envenenadas**, omitía `7SRQ` y conservaba 7 PDBs retirados (`1TW7`, `2ONV`, `5T4X`, `5TXJ`, `5VB8`, `6PSD`, `6VU4`).

---

## 2. Remediación aplicada

- **`curated_targets.csv`** (SHA-256 `2b49cd98...` → `72278c3e...`, fin de línea CRLF según `.gitattributes`):
  - Corregidos los **55 nombres erróneos** y sus áreas terapéuticas según el depósito PDB real.
  - Sincronizadas las **12 cadenas**, **39 familias** (`structural_family`), conteos de `hotspots` y **12 cajas/centros** con `curated_targets.json` (tolerancia < 0,01 Å).
- **`backend/scripts/build_target_aliases.py`** y **`backend/data/target_aliases.json`**:
  - Corregidas las **49 claves erróneas** en `TARGET_ALIASES_ES` y añadidas 7 claves curadas en español para las filas restantes del CSV (`7BVQ`, `5ZBH`, `4ZZZ`, `5L2I`, `4JPS`, `6FBQ`, `7SRQ`).
  - Retirado el parche puntual de `3O96` (ya innecesario con el CSV limpio).
  - Añadido soporte nativo para `.pdb.gz` en `_pdb_files_for` y `_read_pdb_synonyms`.
  - Regenerado `backend/data/target_aliases.json`: **381 / 381 entradas** coincidentes con `curated_targets.json`, `has_structure: true` en 381 / 381 y **0 aliases envenenados**.
- **Gobernanza y pruebas:**
  - Nuevo manifiesto [`docs/catalog_versions/identidad-csv-aliases-2026-12-22.json`](../catalog_versions/identidad-csv-aliases-2026-12-22.json) encadenado a `nombre-2hzi-2026-10-24.json`.
  - [`backend/tests/test_catalog_phase1.py`](../../backend/tests/test_catalog_phase1.py) encadena ahora por el par `(curated_targets_json_sha256, curated_targets_csv_sha256)`.
  - Nuevo guardián [`backend/tests/test_identidad_csv_y_aliases.py`](../../backend/tests/test_identidad_csv_y_aliases.py) con controles negativos explícitos para las 65 etiquetas falsas históricas y la sincronía CSV↔JSON.
  - Regenerado `site/` con `scripts/build_sitio_publico.py` para reflejar la fecha del manifiesto vigente.
- **Lo que NO se tocó (por diseño):**
  - `curated_targets.json` (SHA-256 `f66cd263...`) y `backend/data/disponibilidad_catalogo.json` se conservan intactos; los 4 ajustes menores detectados en `curated_targets.json` (`6B3J` nombre literal, `4ZZZ` familia `methyltransferase`→`transferase`, y revisión de cadena en `6MEO`/`6Y5E`) quedan documentados en `pendientes` del manifiesto para un barrido Meeko dedicado.
  - Ningún artefacto sellado en `scripts/artifacts_science/` fue modificado.

---

## 3. Inventario completo de las 55 filas corregidas en `curated_targets.csv`

| # | PDB | Nombre anterior (erróneo) | Nombre corregido (PDB real) | Cad. CSV antes → ahora |
|---:|:---:|---|---|:---:|
| 3 | `6CM4` | mu-Opioid Receptor | D2 Dopamine Receptor (`DRD2_HUMAN`) | `A` → `A` |
| 5 | `4BVN` | A2A Adenosine Receptor | beta-1 Adrenergic Receptor (Turkey) (`ADRB1_MELGA`) | `A` → `A` |
| 8 | `6WHA` | M2 Muscarinic Receptor | 5-HT2A Serotonin Receptor (`5HT2A_HUMAN`) | `C` (Gβ) → `A` |
| 9 | `5NDD` | CCR5 Chemokine Receptor | PAR2 Protease-Activated Receptor (`PAR2_HUMAN`) | `A` → `A` |
| 10 | `6MEO` | CXCR4 Chemokine Receptor | HIV-1 gp160 / CD4 / CCR5 Complex | `G` → `G` |
| 11 | `7BVQ` | AT1 Angiotensin Receptor | beta-1 Adrenergic Receptor (Human) | `A` → `A` |
| 13 | `5ZBH` | PAR2 Protease-Activated Receptor | Neuropeptide Y Y1 Receptor (`NPY1R_HUMAN`) | `A` → `A` |
| 17 | `4ZZZ` | CDK4/Cyclin D1 Complex | PARP1 Catalytic Domain (`PARP1_HUMAN`) | `A` → `A` |
| 18 | `3WZE` | BTK Bruton Tyrosine Kinase | VEGFR2 (KDR) Kinase (`VGFR2_HUMAN`) | `A` → `A` |
| 19 | `3G0E` | JAK2 Kinase | c-KIT Kinase Domain (`KIT_HUMAN`) | `A` → `A` |
| 20 | `4E4N` | ALK Anaplastic Lymphoma Kinase | JAK1 Kinase (JH1) (`JAK1_HUMAN`) | `A` → `A` |
| 22 | `5Z2R` | CDK6 Cyclin D3 | EcMenD SEPHCHC Synthase (E. coli) (`MEND_ECOLI`) | `F` → `A` |
| 23 | `4BCF` | PI3K-delta Catalytic | CDK9/Cyclin-T1 Kinase (`CDK9_HUMAN`) | `A` → `A` |
| 24 | `3GEN` | VEGFR2 Kinase | BTK Bruton Tyrosine Kinase (`BTK_HUMAN`) | `A` → `A` |
| 25 | `6GUE` | FGFR1 Kinase | CDK2/Cyclin-A2 Kinase (`CDK2_HUMAN`) | `A` → `A` |
| 26 | `5QTS` | MEK1 Kinase | NUDT5 ADP-Sugar Pyrophosphatase (`NUDT5_HUMAN`) | `B` → `B` |
| 27 | `4AUA` | AKT1/PKB Kinase | CDK6 Kinase (`CDK6_HUMAN`) | `A` → `A` |
| 29 | `5L2I` | ER-alpha LBD Estradiol | CDK6 Kinase Palbociclib (`CDK6_HUMAN`) | `A` → `A` |
| 30 | `4JPS` | ER-alpha LBD Bound | PI3K-alpha (p110a/p85a) Kinase (`PK3CA_HUMAN`) | `A` → `A` |
| 31 | `3O96` | ER-alpha LBD Unbound | AKT1/PKB Kinase (`AKT1_HUMAN`) | `A` → `A` |
| 33 | `1X7R` | PPAR-gamma LBD | ER-alpha LBD Genistein (`ESR1_HUMAN`) | `A` → `A` |
| 34 | `3DZY` | Glucocorticoid Receptor LBD | PPAR-gamma/RXR-alpha Complex (`PPARG_HUMAN`) | `D` → `D` |
| 35 | `4OIV` | VDR Vitamin D Receptor | FXR Bile Acid Receptor Antagonist (`NR1H4_HUMAN`) | `B` → `A` |
| 36 | `6FBQ` | ROR-gamma-t Ligand Binding | RXR-alpha DNA-Binding Domain (`RXRA_HUMAN`) | `A` → `A` |
| 37 | `3KJF` | DPP-4 Dipeptidyl Peptidase | Caspase-3 Protease (`CASP3_HUMAN`) | `A` → `A` |
| 38 | `2JDI` | Thrombin Coagulation | F1-ATPase (Bovine Mitochondrial) (`ATPA1_BOVIN`) | `A` → `A` |
| 40 | `4DQC` | BACE-1 Beta-Secretase | HIV-1 Protease (G16C/L38C) Darunavir | `A` → `A` |
| 41 | `5TY1` | MMP-9 Gelatinase B | Carbonic Anhydrase 2 (CA2) (`CAH2_HUMAN`) | `A` → `A` |
| 42 | `5I3T` | ACE2 Peptidase | Linalool Dehydratase-Isomerase (C. defragrans) | `C` → `A` |
| 43 | `5EPN` | Renin Protease | HCV NS3/4A Protease (`C1KIK8_9HEPC`) | `A` → `A` |
| 44 | `4CVL` | Furin Proprotein Convertase | PaMurF Ligase (P. aeruginosa) (`Q9HVZ7_PSEAE`) | `A` → `A` |
| 46 | `5RFY` | HCV NS3/4A Protease | SARS-CoV-2 Mpro (PanDDA) (`R1AB_SARS2`) | `A` → `A` |
| 47 | `1NHY` | HIV-1 Protease | EF1-gamma GST-like Domain (S. cerevisiae) | `A` → `A` |
| 51 | `5NN5` | SGLT2 Transporter | Lysosomal Acid alpha-Glucosidase (GAA) (`LYAG_HUMAN`) | `A` → `A` |
| 53 | `5HYK` | FASN Fatty Acid Synthase | PPAR-alpha LBD (`PPARA_HUMAN`) | `A` → `A` |
| 54 | `6BOS` | ACC Acetyl-CoA Carboxylase | APE1 (APEX1) DNA Lyase (`APEX1_HUMAN`) | `A` → `A` |
| 55 | `5TBO` | HDAC2 Histone Deacetylase | DHODH (P. falciparum) (`PYRD_PLAF7`) | `A` → `A` |
| 56 | `5LSH` | BRD4 Bromodomain BET | Lysozyme C (Human) (`LYSC_HUMAN`) | `A` → `A` |
| 57 | `6G2O` | EZH2 Methyltransferase | NSD3-PWWP1 Domain (`NSD3_HUMAN`) | `A` → `A` |
| 60 | `4EJJ` | CYP2C9 | CYP2A6 (`CP2A6_HUMAN`) | `A` → `A` |
| 61 | `3QXX` | CYP2C19 | BioD Dethiobiotin Synthetase (H. pylori) | `A` → `A` |
| 62 | `2NNJ` | CYP1A2 | CYP2C8 (`CP2C8_HUMAN`) | `A` → `A` |
| 66 | `4W1V` | PDE4B Inflammation | BioA Aminotransferase (M. tuberculosis) | `B` → `B` |
| 67 | `6N7B` | PDE5A cGMP-specific | JAK1 Kinase Domain (`JAK1_HUMAN`) | `A` → `A` |
| 68 | `6Y5E` | GABA-A Receptor | cGAS-Nucleosome Complex (Human) | `J` → `J` |
| 69 | `4I5H` | CFTR Chloride Channel | ERK2 (MAPK1) Kinase (Rat) (`MK01_RAT`) | `A` → `A` |
| 70 | `1HVY` | PARP1 Catalytic | Thymidylate Synthase (Human) (`TYSY_HUMAN`) | `A` → `A` |
| 71 | `6P3D` | KRAS G12C Oncogene | BRAF V600E Kinase Ponatinib (`BRAF_HUMAN`) | `A` → `A` |
| 72 | `4PXZ` | BCL-2 Apoptosis | P2Y12 Purinoceptor (`P2Y12_HUMAN`) | `A` → `A` |
| 73 | `5F4W` | MDM2-p53 Interaction | Tagatose-1,6-bisphosphate Aldolase (S. pyogenes) | `C` → `A` |
| 75 | `6NTW` | DHFR Reductase | YcbB L,D-Transpeptidase (E. coli) (`YCBB_ECOLI`) | `A` → `A` |
| 76 | `3SRW` | DNA Gyrase B | DHFR Dihydrofolate Reductase (S. aureus) | `X` → `X` |
| 77 | `4ZUD` | MAO-B Monoamine Oxidase B | AT1 Angiotensin II Receptor (`AGTR1_HUMAN`) | `A` → `A` |
| 78 | `3L54` | Cholinesterase AChE | PI3K-gamma Catalytic (`PK3CG_HUMAN`) | `A` → `A` |
| 79 | `5WIU` | SOD1 Superoxide Dismutase | D4 Dopamine Receptor (`DRD4_HUMAN`) | `A` → `A` |

*(En las 25 filas restantes cuya proteína ya coincidía se sincronizaron además cadena, familia, hotspots y caja con `curated_targets.json`, destacando `7DFL` cadena `B`→`R`, `6PS2` caja Δ=20,47 Å y `6MVW` caja Δ=24,52 Å.)*
