import { config, collection, singleton, fields } from "@keystatic/core";

// Panel de edición en /keystatic.
// - En local (npm run dev): storage "local", edita los .md directamente.
// - En producción (Cloudflare Pages): storage "github", guarda en el repo
//   MainDavis/maindavis.github.io y Pages redespliega solo.
// El cambio se hace con la variable KEYSTATIC_STORAGE=github en Pages.
const useGitHub = process.env.KEYSTATIC_STORAGE === "github";

const blogSchema = {
  title: fields.slug({ name: { label: "Título" } }),
  date: fields.date({ label: "Fecha", validation: { isRequired: true } }),
  description: fields.text({ label: "Descripción", multiline: true }),
  image: fields.text({ label: "Imagen (ruta /images/...)", validation: { isRequired: false } }),
  tags: fields.array(fields.text({ label: "Tag" }), {
    label: "Tags",
    itemLabel: (props) => props.value,
  }),
  featured: fields.checkbox({ label: "Destacado", defaultValue: false }),
  content: fields.markdoc({
    label: "Contenido",
    extension: "md",
  }),
};

const projectSchema = {
  title: fields.slug({ name: { label: "Título" } }),
  description: fields.text({ label: "Descripción", multiline: true }),
  status: fields.text({ label: "Estado", validation: { isRequired: false } }),
  statusLabel: fields.text({ label: "Etiqueta de estado", validation: { isRequired: false } }),
  version: fields.text({ label: "Versión", validation: { isRequired: false } }),
  owner: fields.text({ label: "Owner", validation: { isRequired: false } }),
  lastUpdated: fields.date({ label: "Última actualización", validation: { isRequired: false } }),
  image: fields.text({ label: "Imagen (ruta /images/...)", validation: { isRequired: false } }),
  tags: fields.array(fields.text({ label: "Tag" }), {
    label: "Tags",
    itemLabel: (props) => props.value,
  }),
  order: fields.integer({ label: "Orden", validation: { isRequired: false } }),
  featured: fields.checkbox({ label: "Destacado", defaultValue: false }),
  content: fields.markdoc({
    label: "Contenido",
    extension: "md",
  }),
};

export default config({
  storage: useGitHub
    ? { kind: "github", repo: "MainDavis/maindavis.github.io" }
    : { kind: "local" },
  ui: {
    brand: { name: "MainDavis" },
    navigation: {
      Blog: ["blogEs", "blogEn"],
      Proyectos: ["projectsEs", "projectsEn"],
      Perfil: ["profile"],
    },
  },
  collections: {
    blogEs: collection({
      label: "Blog (ES)",
      slugField: "title",
      path: "src/content/blogEs/*",
      format: { contentField: "content" },
      schema: blogSchema,
    }),
    blogEn: collection({
      label: "Blog (EN)",
      slugField: "title",
      path: "src/content/blogEn/*",
      format: { contentField: "content" },
      schema: blogSchema,
    }),
    projectsEs: collection({
      label: "Proyectos (ES)",
      slugField: "title",
      path: "src/content/projectsEs/**",
      format: { contentField: "content" },
      schema: projectSchema,
    }),
    projectsEn: collection({
      label: "Proyectos (EN)",
      slugField: "title",
      path: "src/content/projectsEn/**",
      format: { contentField: "content" },
      schema: projectSchema,
    }),
  },
  singletons: {
    profile: singleton({
      label: "Perfil / CV",
      path: "src/data/profile",
      format: { data: "yaml" },
      schema: {
        name: fields.text({ label: "Nombre" }),
        role: fields.text({ label: "Rol" }),
        email: fields.text({ label: "Email" }),
        github: fields.text({ label: "GitHub (usuario)" }),
        linkedin: fields.text({ label: "LinkedIn (usuario)" }),
        summaryEs: fields.text({ label: "Resumen (ES)", multiline: true }),
        summaryEn: fields.text({ label: "Resumen (EN)", multiline: true }),
        focus: fields.array(fields.text({ label: "Área" }), {
          label: "Áreas de enfoque",
          itemLabel: (props) => props.value,
        }),
      },
    }),
  },
});
