import {
  currentSchemaModuleFromDrizzleTables,
  type CurrentSchemaModule,
} from "@outer/effect-drizzle-sqlite/current-schema"
import { sql } from "drizzle-orm"
import { outerIngressArrivals } from "#outer/database/ingress-arrival-schema"
import { outerIngressRefusals } from "#outer/database/ingress-refusal-schema"

const ingressArrivalDrizzleCurrentSchemaModule =
  currentSchemaModuleFromDrizzleTables({
    id: "ingress.arrival",
    owner: "@outer/distro/ingress",
    tables: [outerIngressArrivals],
  })

const ingressArrivalCurrentSchemaModule: CurrentSchemaModule = {
  ...ingressArrivalDrizzleCurrentSchemaModule,
  statements: [
    ...ingressArrivalDrizzleCurrentSchemaModule.statements,
    {
      id: "ingress.arrival.trigger.outer_ingress_arrivals_no_update",
      object: {
        type: "trigger",
        name: "outer_ingress_arrivals_no_update",
        tableName: "outer_ingress_arrivals",
      },
      statement: sql.raw(
        "CREATE TRIGGER outer_ingress_arrivals_no_update BEFORE UPDATE ON outer_ingress_arrivals WHEN OLD.delivered_at IS NOT NULL OR NEW.delivered_at IS NULL OR NEW.arrival_id IS NOT OLD.arrival_id OR NEW.owner_principal_ref IS NOT OLD.owner_principal_ref OR NEW.source_instance_ref IS NOT OLD.source_instance_ref OR NEW.binding_scope_ref IS NOT OLD.binding_scope_ref OR NEW.surface_fingerprint IS NOT OLD.surface_fingerprint OR NEW.event IS NOT OLD.event OR NEW.identity_namespace IS NOT OLD.identity_namespace OR NEW.external_event_id IS NOT OLD.external_event_id OR NEW.revision_id IS NOT OLD.revision_id OR NEW.source_revision_fingerprint IS NOT OLD.source_revision_fingerprint OR NEW.arrival_ordinal IS NOT OLD.arrival_ordinal OR NEW.content_fingerprint IS NOT OLD.content_fingerprint OR NEW.payload_digest IS NOT OLD.payload_digest OR NEW.subject IS NOT OLD.subject OR NEW.received_at IS NOT OLD.received_at OR NEW.arrival_json IS NOT OLD.arrival_json BEGIN SELECT RAISE(ABORT, 'ingress arrivals are immutable except their one delivery mark'); END",
      ),
    },
  ],
}

const ingressRefusalDrizzleCurrentSchemaModule =
  currentSchemaModuleFromDrizzleTables({
    id: "ingress.refusal",
    owner: "@outer/distro/ingress",
    tables: [outerIngressRefusals],
  })

const ingressRefusalCurrentSchemaModule: CurrentSchemaModule = {
  ...ingressRefusalDrizzleCurrentSchemaModule,
  statements: [
    ...ingressRefusalDrizzleCurrentSchemaModule.statements,
    ...(["update", "delete"] as const).map((operation) => ({
      id: `ingress.refusal.trigger.outer_ingress_refusals_no_${operation}`,
      object: {
        type: "trigger" as const,
        name: `outer_ingress_refusals_no_${operation}`,
        tableName: "outer_ingress_refusals",
      },
      statement: sql.raw(
        `CREATE TRIGGER outer_ingress_refusals_no_${operation} BEFORE ${operation.toUpperCase()} ON outer_ingress_refusals BEGIN SELECT RAISE(ABORT, 'ingress refusals are immutable'); END`,
      ),
    })),
  ],
}

export const ingressCurrentSchemaModules = [
  ingressArrivalCurrentSchemaModule,
  ingressRefusalCurrentSchemaModule,
] as const
