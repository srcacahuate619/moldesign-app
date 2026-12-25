# Política de privacidad de MolDesign

**Vigente desde:** 13 de septiembre de 2026
**Última actualización:** 1 de noviembre de 2026
**Responsable:** Johan Amezcua / amezcua-dev.com
**Contacto general y solicitudes de privacidad:** moldesign@amezcua-dev.com
**Soporte y reporte de respuestas de MolChat:** soporte-moldesign@amezcua-dev.com

MolDesign es una aplicación de escritorio local-first para investigación computacional estructural. Esta política describe qué datos trata la aplicación y qué ocurre cuando el usuario activa voluntariamente servicios externos.

## 1. Datos tratados localmente

MolDesign puede guardar en el dispositivo cuentas locales, preferencias, rutas de trabajo, receptores, secuencias, moléculas, configuraciones, corridas, poses, resultados, informes, registros técnicos y respaldos. Estos datos sirven para ejecutar y reproducir el trabajo solicitado por el usuario.

MolDesign no incorpora analítica de uso propia, publicidad, seguimiento entre aplicaciones ni crash reporting remoto. El desarrollador no recibe automáticamente los casos o resultados guardados localmente.

## 2. Credenciales

Las claves de proveedores configuradas por el usuario se cifran en reposo mediante una clave local de la instalación. El cifrado reduce la exposición accidental, pero no protege frente a una persona o programa que ya controle la cuenta del sistema operativo o el dispositivo. El usuario es responsable de limitar el acceso al equipo y revocar las credenciales comprometidas.

## 3. Comunicaciones externas opcionales

El funcionamiento básico y AutoDock Vina son locales. Toda salida de red pasa por la puerta de consentimiento `backend/services/red.py`, que impone tres garantías verificables en código:

- **Consentimiento por cuenta y destino (`servicio@host`)**: antes de autorizar se muestra la finalidad y qué datos salen; si el destino cambia de host, el permiso deja de aplicar.
- **Catálogo cerrado de destinos declarados**: cualquier host fuera del catálogo configurado se rechaza por defecto.
- **Modo offline verificable (`MOLDESIGN_OFFLINE=1`)**: bloquea cualquier petición saliente incluso si existían permisos previos.

Sólo cuando el usuario activa y autoriza una función externa, MolDesign puede comunicar los datos necesarios al proveedor correspondiente:

- **Blender y Molecular Nodes:** al solicitar su instalación para Molcy se descargan Blender desde `download.blender.org` y el catálogo y la extensión desde `extensions.blender.org`, mediante el gestor de Blender. Las peticiones identifican los archivos o paquetes solicitados; no envían los casos científicos.
- **AlphaFold DB (`alphafold.ebi.ac.uk`):** identificadores UniProt para consultar y descargar estructuras predichas; las búsquedas por gen consultan también UniProt.
- **Hugging Face:** identificadores de modelos y descarga de archivos seleccionados.
- **RCSB PDB, PubChem, ChEMBL y UniProt:** identificadores, nombres, secuencias, PDB IDs, SMILES o consultas científicas necesarias.
- **OpenAI, Anthropic u otro proveedor de IA configurado:** el texto y contexto que el usuario decida enviar, junto con la credencial del proveedor.
- **Sellado temporal externo opt-in (RFC 3161 y OpenTimestamps):** cuando el usuario solicita explícitamente exportar un paquete sellado, MolDesign puede enviar **únicamente el hash SHA-256** del paquete `dossier.zip` (nunca los archivos científicos, SMILES ni el dossier) a la autoridad de sellado RFC 3161 (`timestamp.digicert.com` o `freetsa.org`) y/o a los calendarios públicos OpenTimestamps (`a.pool.opentimestamps.org`, `b.pool.opentimestamps.org`). El servidor remoto conoce la hora e IP de la solicitud; en OpenTimestamps el compromiso agregado se ancla en la blockchain pública e inmutable de Bitcoin.
- **Solana devnet (prueba de concepto):** dirección pública de la cartera y un memo técnico. Una blockchain pública es observable e inmutable; no se debe incluir información personal, confidencial ni un resultado con significado de certificación científica.

Esos terceros procesan los datos bajo sus propias condiciones y políticas. MolDesign no controla su conservación posterior. Antes de usar una integración, el usuario debe comprobar que puede comunicar legalmente esos datos, especialmente si pertenecen a pacientes, clientes, colaboradores o investigaciones confidenciales.

## 4. Texto generado por IA (MolChat)

MolDesign incluye **MolChat**, un asistente que responde con texto generado por un modelo de lenguaje. Lo que escribe MolChat **no es un resultado calculado**: los números del expediente —afinidad, poses, propiedades, controles— salen de AutoDock Vina y de los modelos de reescalado, no del asistente. Una respuesta de MolChat puede ser incorrecta, estar incompleta o describir mal un resultado propio, y no debe citarse como evidencia.

- **Dónde corre.** MolChat no trae un proveedor de IA activo por omisión: hasta que la persona elige y configura uno, no responde y la aplicación lo dice en pantalla. Con un modelo local, la conversación no sale del equipo; un proveedor en la nube sólo interviene si la persona lo configura **y** autoriza su destino, y hasta entonces el turno no se envía.
- **Qué sale cuando se autoriza.** El texto de la conversación, el contexto de caso y molécula asociado y la credencial del proveedor. El destino concreto (`proveedor@host`) se muestra antes de autorizarlo y la autorización no se hereda al cambiarlo.
- **Cómo reportar una respuesta.** Cada respuesta de MolChat lleva un botón **«Reportar respuesta»** que abre el programa de correo del usuario con la respuesta y el proveedor ya escritos, dirigido a **soporte-moldesign@amezcua-dev.com**. No se envía nada hasta que la persona lo manda: MolDesign no transmite conversaciones por su cuenta, tampoco para procesar un reporte.
- **Sin entrenamiento con tus datos.** MolDesign no usa las conversaciones ni los casos para entrenar ni ajustar ningún modelo. Lo que haga con ellos un proveedor en la nube que el usuario haya autorizado se rige por las condiciones de ese proveedor.

## 5. Modelos descargables

ESMFold y los modelos de lenguaje pesados no se incluyen necesariamente en la instalación. Si el usuario solicita su descarga, la aplicación contacta al repositorio indicado. Tras descargarse, la inferencia configurada como local no transmite por sí misma las muestras al autor de MolDesign.

## 6. Conservación y eliminación

Los datos locales permanecen hasta que el usuario los elimina, borra el espacio de trabajo o desinstala la aplicación. La desinstalación puede no borrar carpetas de trabajo o respaldos elegidos por el usuario. Las copias exportadas deben eliminarse por separado. MolDesign no puede borrar datos ya enviados a un tercero o publicados en Solana devnet.

## 7. Investigación sensible

MolDesign no está diseñado para almacenar datos clínicos identificables y no debe usarse como sistema de expediente médico. No envíe información personal, secretos comerciales o materiales sujetos a acuerdos de confidencialidad a integraciones externas sin la autorización y las salvaguardas correspondientes.

## 8. Cambios y contacto

Esta política se actualizará cuando cambien las funciones de red o el tratamiento de datos. La versión vigente se publicará con el código y en la página oficial del producto. Preguntas o solicitudes de privacidad: **moldesign@amezcua-dev.com**. Soporte de la aplicación y reporte de respuestas de MolChat: **soporte-moldesign@amezcua-dev.com**.

---

## English summary

MolDesign is local-first. Research cases and results remain on the user's device unless the user explicitly invokes an external integration. MolDesign includes no first-party analytics, advertising, cross-app tracking, or remote crash reporting. Optional requests may send the minimum necessary query data to Hugging Face, RCSB PDB, PubChem, ChEMBL, UniProt, a user-configured AI provider, optional external timestamping services (RFC 3161 TSA or OpenTimestamps calendars, receiving only the SHA-256 hash of a package plus request time/IP), or Solana devnet, each under its own terms. Public blockchain anchors (Bitcoin via OpenTimestamps, Solana devnet) are observable and effectively immutable.

Optional requests also contact AlphaFold DB (`alphafold.ebi.ac.uk`) with UniProt identifiers to look up and download predicted structures. Installing Molcy dependencies on request downloads Blender from `download.blender.org` and Molecular Nodes through Blender’s extension manager at `extensions.blender.org`; requests identify files or packages and do not upload research cases.

**Generative AI.** MolDesign ships MolChat, an assistant whose answers are written by a language model. Those answers are not computed results — the numbers in a case file come from AutoDock Vina and the rescoring models — and they can be wrong. MolChat has no active AI provider by default: until the user chooses and configures one, it does not answer and the app says so on screen. With a local model the conversation stays on the computer; a cloud provider is used only if the user configures one **and** authorizes its destination, and until then the turn is not sent. Every answer carries a **Report answer** button that opens the user's own mail client with the answer and the provider filled in, addressed to **soporte-moldesign@amezcua-dev.com**; nothing is transmitted until the person sends it. MolDesign does not use conversations or cases to train or fine-tune any model.

Privacy and general contact: **moldesign@amezcua-dev.com**. Application support: **soporte-moldesign@amezcua-dev.com**.
