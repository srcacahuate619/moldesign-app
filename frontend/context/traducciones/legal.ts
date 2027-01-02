// =====================================================================
// Legal — términos, privacidad y licencias
// =====================================================================
//
// POR QUÉ ESTE MÓDULO SE TRADUCE DISTINTO QUE LOS DEMÁS. Aquí no se busca que
// suene natural: se busca que diga EXACTAMENTE lo mismo. Un texto legal
// traducido «con soltura» cambia lo que el producto se compromete a hacer, y
// esta pantalla es de las que un revisor de la Store abre seguro.
//
// TRES COSAS QUE NO SE SUAVIZAN AL CRUZAR DE IDIOMA:
//
//   1. Lo que el producto NO es. «No es un dispositivo médico ni reemplaza el
//      juicio clínico» no puede volverse «is not intended as a medical device»:
//      la intención no es el punto, la calificación sí.
//
//   2. La ausencia de garantía. «Tal cual», sin garantías expresas o
//      implícitas, es fórmula reconocible —«as is», without warranties of any
//      kind— y se escribe con esa fórmula, no con una paráfrasis.
//
//   3. Lo que un certificado NO concede. «No concede automáticamente una
//      patente ni otro derecho registral» tiene que seguir negando lo mismo.
//
// Y lo que dice de privacidad no puede volverse absoluto en ninguno de los dos
// idiomas: hay descargas de Hugging Face, consultas al RCSB y proveedores de IA
// opcionales. `idiomasCompletos.test.ts` lo comprueba con una regla explícita.

import type { ModuloDeTraduccion } from "./index";

export const legal: ModuloDeTraduccion = {
  es: {
    // ── Contenedor ────────────────────────────────────────────────
    lg_titulo: "Información legal",
    lg_privacy_legal_title: "Legal y privacidad",
    lg_back_to_licenses: "Volver",
    lg_cerrar: "Cerrar información legal",
    lg_repositorio: "Repositorio de esta versión",
    lg_pestana_terminos: "Términos",
    lg_pestana_privacidad: "Privacidad",
    lg_pestana_licencias: "Licencias",
    lg_version_vigente: "Versión {version} · Vigente desde {fecha}",
    lg_fecha_vigencia: "10 de septiembre de 2026",

    // ── Documentos empaquetados ───────────────────────────────────
    lg_boton_inventario: "Inventario completo",
    lg_boton_comercial: "Uso comercial",
    lg_doc_inventario: "Inventario completo de terceros",
    lg_doc_fuente: "Fuente y recompilación",
    lg_doc_comercial: "Licencia de uso comercial",

    // ── Términos ──────────────────────────────────────────────────
    lg_terminos_titulo: "Condiciones de uso científico",
    lg_terminos_intro:
      "MolDesign es una herramienta de investigación computacional. Sus "
      + "resultados son hipótesis in silico y requieren validación experimental.",
    lg_terminos_1_titulo: "1. Alcance y uso responsable",
    lg_terminos_1:
      "No es un dispositivo médico ni reemplaza el juicio clínico, farmacéutico, "
      + "toxicológico o regulatorio. El usuario debe cumplir la legislación "
      + "aplicable y no utilizar la plataforma para actividades ilícitas.",
    lg_terminos_2_titulo: "2. Resultados y reproducibilidad",
    lg_terminos_2:
      "Scores, poses, propiedades y explicaciones dependen de los datos, "
      + "versiones, parámetros y modelos registrados en cada corrida. Ninguna "
      + "predicción constituye por sí sola evidencia experimental.",
    lg_terminos_3_titulo: "3. Datos y trabajos del usuario",
    lg_terminos_3:
      "MolDesign no reclama propiedad sobre las moléculas, casos o resultados "
      + "aportados por el usuario. Un certificado criptográfico acredita "
      + "integridad y fecha, pero no concede automáticamente una patente ni otro "
      + "derecho registral.",
    lg_terminos_4_titulo: "4. Código, modelos y componentes de terceros",
    lg_terminos_4_a:
      "El código y los modelos propios identificados de MolDesign se ofrecen bajo",
    lg_terminos_4_b:
      "para fines no comerciales. Cualquier uso comercial requiere un acuerdo "
      + "escrito separado. Los conjuntos de datos, modelos y componentes de "
      + "terceros conservan sus propias licencias.",
    lg_terminos_5_titulo: "5. Servicios opcionales",
    lg_terminos_5:
      "Algunas funciones sólo operan si el usuario configura o descarga recursos "
      + "externos, entre ellos Hugging Face, Solana o proveedores de IA. Su "
      + "disponibilidad y condiciones dependen de cada proveedor.",
    lg_terminos_6_titulo: "6. Sin garantía",
    lg_terminos_6:
      "El software se proporciona «tal cual», sin garantías expresas o "
      + "implícitas, dentro de los límites permitidos por la legislación "
      + "aplicable y por las licencias incluidas.",

    // ── Privacidad ────────────────────────────────────────────────
    lg_privacidad_titulo: "Privacidad local-first",
    lg_privacidad_intro:
      "Los casos y resultados permanecen en el espacio de trabajo local, salvo "
      + "cuando el usuario activa una integración externa identificada.",
    lg_privacidad_sello_casos: "Casos locales",
    lg_privacidad_sello_analitica: "Sin analítica propia",
    lg_privacidad_sello_red: "Red bajo demanda",
    lg_privacidad_1_titulo: "1. Datos almacenados",
    lg_privacidad_1:
      "Cuentas locales, configuraciones, receptores, moléculas, corridas, "
      + "resultados y respaldos se guardan en el dispositivo y se separan por "
      + "usuario y sesión.",
    lg_privacidad_2_titulo: "2. Conexiones externas explícitas",
    lg_privacidad_2:
      "Descargar modelos desde Hugging Face, consultar fuentes científicas, "
      + "certificar en Solana o usar un proveedor de IA transmite a ese tercero "
      + "la información necesaria para la operación. La interfaz debe identificar "
      + "esa salida antes de ejecutarla.",
    lg_privacidad_3_titulo: "3. Telemetría",
    lg_privacidad_3:
      "MolDesign no incorpora analítica de producto ni crash reporting remoto. "
      + "Los componentes locales se configuran para desactivar telemetría propia "
      + "cuando ofrecen esa opción. Los servicios externos mantienen políticas "
      + "independientes.",
    lg_privacidad_4_titulo: "4. Credenciales y respaldos",
    lg_privacidad_4:
      "Las credenciales configuradas y los archivos exportados quedan bajo "
      + "control del usuario. No deben compartirse respaldos que contengan "
      + "información confidencial sin la protección correspondiente.",

    // ── Licencias ─────────────────────────────────────────────────
    lg_licencias_titulo: "Licencias y código fuente",
    lg_licencias_intro:
      "Esta pantalla resume los componentes que requieren atención especial. El "
      + "inventario completo del runtime y los textos íntegros se distribuyen con "
      + "la aplicación.",
    lg_aviso_incluido: "Aviso incluido",
    lg_componentes_destacados: "Componentes destacados",
    lg_atencion_copyleft: "Copyleft",
    lg_atencion_atribucion: "Atribución requerida",
    lg_atencion_bloqueo: "Bloqueo de distribución",
    lg_programa_independiente:
      "Programa independiente: se ejecuta como proceso aparte y sólo intercambia "
      + "archivos. MolDesign no lo enlaza ni importa su código.",
    lg_enlazado:
      "Se enlaza o se importa desde el código de MolDesign.",
    lg_rol_open_babel: "Conversión estructural de respaldo (PDBQT → SDF). El ejecutable empaquetado reporta internamente 3.1.0 por una corrección de empaquetado; el valor medido consta en el manifiesto del paquete.",
    lg_rol_molcy: "Vídeos y fotos de Molcy; obra propia de MolDesign que se ejecuta dentro de Blender",
    lg_rol_molchat: "Asistente de laboratorio; obra propia de MolDesign que corre en un proceso aparte y habla por HTTP local",
    lg_rol_blender: "Ejecuta el motor Molcy; se descarga a petición y no viaja en el instalador",
    lg_rol_molecular_nodes: "Construye las moléculas de las escenas de Molcy; se instala a petición y no viaja en el instalador",
    lg_rol_meeko: "Preparación AutoDock",
    lg_rol_mdanalysis: "Lectura de estructuras para el análisis de interacciones (ProLIF)",
    lg_rol_griddataformats: "Dependencia de MDAnalysis",
    lg_rol_paramiko: "Dependencia transitiva de fsspec; ningún módulo de MolDesign la usa",
    lg_rol_gemmi: "Lectura de mmCIF/PDBx de los receptores propios",
    lg_rol_xtb: "Motor cuántico",
    lg_rol_rpc_websockets: "Dependencia transitiva de Solana Web3.js",
    lg_rol_tabpfn: "Modelo fundacional tabular; viaja en el runtime y ninguna ruta de 1.0.4 lo usa",
    lg_rol_reportlab: "PDF del dossier y de los certificados; empaqueta la tipografía DarkGarden (GPL con excepción de fuente), que MolDesign no usa",
    lg_rol_vcruntime: "Bibliotecas de ejecución de los programas nativos; no las cubre la licencia de MolDesign",
    lg_rol_esmfold: "Plegado de péptidos; sus pesos se descargan a petición",
    lg_rol_llama: "Inferencia LLM local",
    lg_rol_tinyasr: "Dictado local offline para MolChat (biblioteca nativa y pesos INT4 empaquetados)",
    lg_rol_vina: "Docking; en Windows incluye además vina_trace, una copia modificada que registra la búsqueda",
    lg_rol_rtmscore: "Rescoring de investigación",
    lg_rol_rcsb: "Estructuras y metadatos estructurales base · 381 receptores curados · cita científica recomendada",
    lg_rol_uniprot: "Fuente: UniProtKB; descripciones funcionales · traducción/adaptación al español: MolDesign",
    lg_rol_moltalk: "Inspiró la elevación 2D → 3D de Moldex y del editor; MolDesign reimplementa su método de alineación y no incluye su código",
    lg_metodo_adaptado:
      "Método adaptado: MolDesign reimplementa su idea en código propio. No viaja código suyo; se conserva su aviso de licencia.",
    lg_version_molecular_nodes: "la que instala Blender Extensions",
    lg_version_rtmscore: "snapshot integrado",
    lg_version_rcsb: "381 estructuras",
    lg_version_uniprot: "comentario FUNCTION",
    lg_nota_licencia_propia:
      "Uso, estudio, modificación y redistribución no comerciales permitidos. El "
      + "uso comercial requiere una licencia escrita separada. Es "
      + "source-available, no open source según OSI.",
    lg_nota_tabpfn:
      "Atribución exigida por la Prior Labs License 1.2 para productos que "
      + "incorporan TabPFN.",
    lg_nota_upstream:
      "La copia integrada incluye el texto upstream y su atribución: "
      + "Copyright (c) 2023 sc8668. La licencia permite uso y redistribución "
      + "comercial conservando ese aviso.",
    lg_pie_local_first: "Local-first · conexiones externas identificadas",
    lg_no_es_asesoria:
      "Los modelos descargables muestran su licencia y procedencia por separado "
      + "antes de instalarse. Este resumen técnico no sustituye asesoría jurídica "
      + "profesional.",
  },
  en: {
    lg_titulo: "Legal information",
    lg_privacy_legal_title: "Legal and privacy",
    lg_back_to_licenses: "Back",
    lg_cerrar: "Close legal information",
    lg_repositorio: "Repository for this version",
    lg_pestana_terminos: "Terms",
    lg_pestana_privacidad: "Privacy",
    lg_pestana_licencias: "Licenses",
    lg_version_vigente: "Version {version} · In force since {fecha}",
    lg_fecha_vigencia: "10 September 2026",

    lg_boton_inventario: "Full inventory",
    lg_boton_comercial: "Commercial use",
    lg_doc_inventario: "Full third-party inventory",
    lg_doc_fuente: "Source and rebuild",
    lg_doc_comercial: "Commercial use license",

    lg_terminos_titulo: "Conditions of scientific use",
    lg_terminos_intro:
      "MolDesign is a computational research tool. Its results are in silico "
      + "hypotheses and require experimental validation.",
    lg_terminos_1_titulo: "1. Scope and responsible use",
    lg_terminos_1:
      "It is not a medical device and does not replace clinical, pharmaceutical, "
      + "toxicological or regulatory judgment. The user must comply with "
      + "applicable law and must not use the platform for unlawful activities.",
    lg_terminos_2_titulo: "2. Results and reproducibility",
    lg_terminos_2:
      "Scores, poses, properties and explanations depend on the data, versions, "
      + "parameters and models recorded in each run. No prediction on its own "
      + "constitutes experimental evidence.",
    lg_terminos_3_titulo: "3. User data and work",
    lg_terminos_3:
      "MolDesign claims no ownership over the molecules, cases or results "
      + "contributed by the user. A cryptographic certificate attests integrity "
      + "and date, but does not automatically grant a patent or any other "
      + "registered right.",
    lg_terminos_4_titulo: "4. Third-party code, models and components",
    lg_terminos_4_a:
      "The identified MolDesign code and in-house models are offered under",
    lg_terminos_4_b:
      "for non-commercial purposes. Any commercial use requires a separate "
      + "written agreement. Third-party datasets, models and components keep "
      + "their own licenses.",
    lg_terminos_5_titulo: "5. Optional services",
    lg_terminos_5:
      "Some features only work if the user configures or downloads external "
      + "resources, among them Hugging Face, Solana or AI providers. Their "
      + "availability and terms depend on each provider.",
    lg_terminos_6_titulo: "6. No warranty",
    lg_terminos_6:
      "The software is provided “as is”, without warranties express or "
      + "implied, to the extent permitted by applicable law and by the licenses "
      + "included.",

    lg_privacidad_titulo: "Local-first privacy",
    lg_privacidad_intro:
      "Cases and results stay in the local workspace, except when the user "
      + "enables an identified external integration.",
    lg_privacidad_sello_casos: "Local cases",
    lg_privacidad_sello_analitica: "No analytics of our own",
    lg_privacidad_sello_red: "Network on demand",
    lg_privacidad_1_titulo: "1. Stored data",
    lg_privacidad_1:
      "Local accounts, settings, receptors, molecules, runs, results and backups "
      + "are saved on the device and kept separate per user and session.",
    lg_privacidad_2_titulo: "2. Explicit external connections",
    lg_privacidad_2:
      "Downloading models from Hugging Face, querying scientific sources, "
      + "certifying on Solana or using an AI provider transmits to that third "
      + "party the information needed for the operation. The interface must "
      + "identify that outbound traffic before running it.",
    lg_privacidad_3_titulo: "3. Telemetry",
    lg_privacidad_3:
      "MolDesign includes no product analytics and no remote crash reporting. "
      + "Local components are configured to disable their own telemetry where "
      + "they offer that option. External services keep independent policies.",
    lg_privacidad_4_titulo: "4. Credentials and backups",
    lg_privacidad_4:
      "Configured credentials and exported files remain under the user's "
      + "control. Backups containing confidential information should not be "
      + "shared without appropriate protection.",

    lg_licencias_titulo: "Licenses and source code",
    lg_licencias_intro:
      "This screen summarizes the components that need special attention. The "
      + "full runtime inventory and the complete texts are distributed with the "
      + "application.",
    lg_componentes_destacados: "Highlighted components",
    lg_aviso_incluido: "Notice included",
    lg_atencion_copyleft: "Copyleft",
    lg_atencion_atribucion: "Attribution required",
    lg_atencion_bloqueo: "Distribution blocked",
    lg_programa_independiente:
      "Independent program: it runs as a separate process and only exchanges "
      + "files. MolDesign neither links it nor imports its code.",
    lg_enlazado: "It is linked or imported from MolDesign's own code.",
    lg_rol_open_babel: "Fallback structural conversion (PDBQT → SDF). The packaged executable reports 3.1.0 internally because of a packaging fix; the measured value is in the package manifest.",
    lg_rol_molcy: "Molcy's videos and photos; MolDesign's own work, run inside Blender",
    lg_rol_molchat: "Laboratory assistant; MolDesign's own work, run in a separate process that talks over local HTTP",
    lg_rol_blender: "Runs the Molcy engine; downloaded on request and not shipped with the installer",
    lg_rol_molecular_nodes: "Builds the molecules in Molcy's scenes; installed on request and not shipped with the installer",
    lg_rol_meeko: "AutoDock preparation",
    lg_rol_mdanalysis: "Structure reading for interaction analysis (ProLIF)",
    lg_rol_griddataformats: "Dependency of MDAnalysis",
    lg_rol_paramiko: "Transitive dependency of fsspec; no MolDesign module uses it",
    lg_rol_gemmi: "mmCIF/PDBx reading for your own receptors",
    lg_rol_xtb: "Quantum engine",
    lg_rol_rpc_websockets: "Transitive dependency of Solana Web3.js",
    lg_rol_tabpfn: "Tabular foundation model; ships in the runtime and no 1.0.4 workflow uses it",
    lg_rol_reportlab: "Dossier and certificate PDFs; it bundles the DarkGarden typeface (GPL with font exception), which MolDesign does not use",
    lg_rol_vcruntime: "Runtime libraries of the native programs; not covered by MolDesign's license",
    lg_rol_esmfold: "Peptide folding; its weights are downloaded on request",
    lg_rol_llama: "Local LLM inference",
    lg_rol_tinyasr: "Offline local dictation for MolChat (bundled native library and INT4 weights)",
    lg_rol_vina: "Docking; on Windows it also includes vina_trace, a modified copy that records the search",
    lg_rol_rtmscore: "Research rescoring",
    lg_rol_rcsb: "Base structures and structural metadata · 381 curated receptors · recommended scientific citation",
    lg_rol_uniprot: "Source: UniProtKB; functional descriptions · translation/adaptation into Spanish: MolDesign",
    lg_rol_moltalk: "Inspired the 2D → 3D lift in Moldex and the editor; MolDesign reimplements its alignment method and does not include its code",
    lg_metodo_adaptado:
      "Adapted method: MolDesign reimplements the idea in its own code. None of its code ships; its license notice is kept.",
    lg_version_molecular_nodes: "the version Blender Extensions installs",
    lg_version_rtmscore: "integrated snapshot",
    lg_version_rcsb: "381 structures",
    lg_version_uniprot: "FUNCTION comment",
    lg_nota_licencia_propia:
      "Non-commercial use, study, modification and redistribution are permitted. "
      + "Commercial use requires a separate written license. It is "
      + "source-available, not open source under the OSI definition.",
    lg_nota_tabpfn:
      "Attribution required by the Prior Labs License 1.2 for products that "
      + "incorporate TabPFN.",
    lg_nota_upstream:
      "The bundled copy includes the upstream text and its attribution: "
      + "Copyright (c) 2023 sc8668. The license permits commercial use and "
      + "redistribution provided that notice is kept.",
    lg_pie_local_first: "Local-first · external connections identified",
    lg_no_es_asesoria:
      "Downloadable models show their license and provenance separately before "
      + "being installed. This technical summary does not replace professional "
      + "legal advice.",
  },
};
