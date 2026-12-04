import {
  FleetFactJsonValueSchema,
  type FleetFactJsonValue,
} from "@outer/gate/contracts/fleet-fact"
import type { ManagedPolicyDocument } from "@outer/gate/contracts/managed-policy"
import { Option, Predicate, Schema } from "effect"

export const MACOS_MANAGED_PREFERENCE_DOMAIN = "ai.outer.desktop"
export const WINDOWS_POLICY_SUBKEY = "SOFTWARE\\Policies\\OuterMachines\\Outer"
export const WINDOWS_POLICY_KEY = `HKLM\\${WINDOWS_POLICY_SUBKEY}`
export const WINDOWS_POLICY_VALUE = "Policy"

const escapeXml = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")

const decodeJsonValue = Schema.decodeUnknownSync(
  Schema.fromJsonString(FleetFactJsonValueSchema),
)

function plistValue(value: FleetFactJsonValue, indent: string): string {
  const inner = `${indent}  `
  if (Predicate.isString(value))
    return `${indent}<string>${escapeXml(value)}</string>`
  if (Predicate.isBoolean(value)) return `${indent}<${value} />`
  if (Predicate.isNumber(value))
    return Number.isInteger(value)
      ? `${indent}<integer>${value}</integer>`
      : `${indent}<real>${value}</real>`
  if (value === null) return `${indent}<string></string>`
  if (Array.isArray(value))
    return `${indent}<array>\n${value.map((item: FleetFactJsonValue) => plistValue(item, inner)).join("\n")}\n${indent}</array>`
  return `${indent}<dict>\n${Object.entries(value)
    .map(
      ([key, item]) =>
        `${inner}<key>${escapeXml(key)}</key>\n${plistValue(item, inner)}`,
    )
    .join("\n")}\n${indent}</dict>`
}

function nullPath(
  value: FleetFactJsonValue,
  path: ReadonlyArray<string>,
): Option.Option<ReadonlyArray<string>> {
  if (value === null) return Option.some(path)
  if (Predicate.isString(value) || Predicate.isBoolean(value))
    return Option.none()
  if (Predicate.isNumber(value)) return Option.none()
  const entries: ReadonlyArray<readonly [string, FleetFactJsonValue]> =
    Array.isArray(value)
      ? value.map((item: FleetFactJsonValue, index) => [String(index), item])
      : Object.entries(value)
  for (const [key, item] of entries) {
    const found = nullPath(item, [...path, key])
    if (Option.isSome(found)) return found
  }
  return Option.none()
}

export function macosProfile(
  document: ManagedPolicyDocument,
  uuids: { readonly profile: string; readonly payload: string },
):
  | { readonly kind: "valid"; readonly profile: string }
  | { readonly kind: "invalid"; readonly reason: string } {
  const tree = decodeJsonValue(JSON.stringify(document))
  const empty = nullPath(tree, [])
  if (Option.isSome(empty))
    return {
      kind: "invalid",
      reason: `${empty.value.join(".")} is null, which a configuration profile cannot hold. Deploy this policy as a file.`,
    }
  const name = document.organization.name
  const profile = decodeJsonValue(
    JSON.stringify({
      PayloadContent: [
        {
          PayloadDisplayName: "Outer policy",
          PayloadIdentifier: `${MACOS_MANAGED_PREFERENCE_DOMAIN}.policy.${uuids.payload}`,
          PayloadType: MACOS_MANAGED_PREFERENCE_DOMAIN,
          PayloadUUID: uuids.payload,
          PayloadVersion: 1,
          ...document,
        },
      ],
      PayloadDescription: "Configures Outer for every person on this Mac.",
      PayloadDisplayName: `Outer policy for ${name}`,
      PayloadIdentifier: `${MACOS_MANAGED_PREFERENCE_DOMAIN}.policy`,
      PayloadOrganization: name,
      PayloadScope: "System",
      PayloadType: "Configuration",
      PayloadUUID: uuids.profile,
      PayloadVersion: 1,
    }),
  )
  return {
    kind: "valid",
    profile: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
${plistValue(profile, "")}
</plist>
`,
  }
}

export function windowsAdmx() {
  return `<?xml version="1.0" encoding="utf-8"?>
<policyDefinitions xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" revision="1.0" schemaVersion="1.0" xmlns="http://schemas.microsoft.com/GroupPolicy/2006/07/PolicyDefinitions">
  <policyNamespaces>
    <target prefix="outer" namespace="OuterMachines.Policies.Outer" />
  </policyNamespaces>
  <resources minRequiredRevision="1.0" />
  <supportedOn>
    <definitions>
      <definition name="SUPPORTED_Outer" displayName="$(string.SUPPORTED_Outer)" />
    </definitions>
  </supportedOn>
  <categories>
    <category name="Outer" displayName="$(string.Outer)" />
  </categories>
  <policies>
    <policy name="Policy" class="Machine" displayName="$(string.Policy)" explainText="$(string.Policy_Help)" key="${WINDOWS_POLICY_SUBKEY}" presentation="$(presentation.Policy)">
      <parentCategory ref="Outer" />
      <supportedOn ref="SUPPORTED_Outer" />
      <elements>
        <text id="Policy" valueName="${WINDOWS_POLICY_VALUE}" maxLength="1048576" required="true" />
      </elements>
    </policy>
  </policies>
</policyDefinitions>
`
}

export function windowsAdml() {
  return `<?xml version="1.0" encoding="utf-8"?>
<policyDefinitionResources xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" revision="1.0" schemaVersion="1.0" xmlns="http://schemas.microsoft.com/GroupPolicy/2006/07/PolicyDefinitions">
  <displayName>Outer</displayName>
  <description>Policies for Outer</description>
  <resources>
    <stringTable>
      <string id="Outer">Outer</string>
      <string id="SUPPORTED_Outer">Outer with managed policy support</string>
      <string id="Policy">Managed policy</string>
      <string id="Policy_Help">The whole managed policy as one line of JSON. Check it first with outer policy check. Outer will not start with a policy it cannot read.</string>
    </stringTable>
    <presentationTable>
      <presentation id="Policy">
        <textBox refId="Policy"><label>Policy JSON</label></textBox>
      </presentation>
    </presentationTable>
  </resources>
</policyDefinitionResources>
`
}

export function debianPolicyPackage(document: ManagedPolicyDocument) {
  const slug =
    document.organization.name
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/gu, "-")
      .replaceAll(/^-|-$/gu, "") || "organization"
  return {
    control: `Package: outer-policy-${slug}
Version: 1.0
Architecture: all
Maintainer: ${document.organization.name}
Description: Outer managed policy for ${document.organization.name}
 Installs the machine policy Outer reads from /etc/outer/policy.json.
`,
    conffiles: "/etc/outer/policy.json\n",
    policy: `${JSON.stringify(document, null, 2)}\n`,
  }
}
