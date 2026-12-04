export const appMimeType = 'text/html;profile=mcp-app';

export function inlineResource(uri: string, origin: string, html: string) {
  return { contents: [{
    uri, mimeType: appMimeType, text: html,
    _meta: {
      ui: { domain: origin, prefersBorder: true, csp: { connectDomains: [], resourceDomains: [] } },
      'openai/ui': { availableDisplayModes: ['inline'] },
      'openai/widgetDomain': origin, 'openai/widgetPrefersBorder': true,
      'openai/widgetCSP': { connect_domains: [], resource_domains: [], redirect_domains: [origin] },
    },
  }] };
}
