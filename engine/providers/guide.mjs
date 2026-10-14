// Guide provider: delivery is a document, not a resource.
//
// It deliberately exports no provisioning verbs — nothing can ask this provider
// for credentials, a spec or a health check, because validateManifest refuses a
// provision block on a guide-only service and refuses `guide` as any service's
// provision.provider. Fulfil recognises a guide by manifest.guide_anchor and
// upserts a resource record carrying the link into pages/serverless-guides.html
// instead of building anything.
//
// It sits in the registry because requires.providers is the capability list a
// service declares against, and the boundary test keeps that list equal to what
// the engine actually implements. Delivering a link is a capability — this is
// where it says so.

export const id = 'guide';
