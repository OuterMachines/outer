CREATE TABLE "outer_account_data_revisions" ("id" integer PRIMARY KEY NOT NULL, "revision" integer NOT NULL, CONSTRAINT "outer_account_data_revisions_one_row_check" CHECK ("outer_account_data_revisions"."id" = 1));
--> statement-breakpoint
CREATE TABLE "outer_account_folder_preparations" ("folder_id" text PRIMARY KEY NOT NULL, "owner_json" text NOT NULL, "definition_json" text NOT NULL, "state" text NOT NULL, "message" text, "started_at" text NOT NULL, "updated_at" text NOT NULL, CONSTRAINT "outer_account_folder_preparations_state_check" CHECK ("outer_account_folder_preparations"."state" IN ('preparing', 'failed')));
--> statement-breakpoint
CREATE TABLE "outer_account_invites" ("id" text PRIMARY KEY NOT NULL, "invited_by_person_id" text NOT NULL, "code_hash" text NOT NULL, "status" text NOT NULL, "wrong_guesses" integer NOT NULL DEFAULT 0, "joined_person_id" text, "created_at" text NOT NULL, "updated_at" text NOT NULL, "expires_at" text NOT NULL, "used_at" text, CONSTRAINT "outer_account_invites_status_check" CHECK ("outer_account_invites"."status" IN ('waiting', 'used', 'spent')), CONSTRAINT "outer_account_invites_wrong_guesses_check" CHECK ("outer_account_invites"."wrong_guesses" >= 0), CONSTRAINT "outer_account_invites_used_check" CHECK (("outer_account_invites"."status" = 'used') = ("outer_account_invites"."used_at" IS NOT NULL)));
--> statement-breakpoint
CREATE TABLE "outer_admission_receipt_boundary_refs" ("receipt_id" text NOT NULL, "family" text NOT NULL, "ordinal" integer NOT NULL, "boundary_ref" text NOT NULL, CONSTRAINT "outer_admission_receipt_boundary_refs_pk" PRIMARY KEY ("receipt_id", "family", "ordinal"), CONSTRAINT "outer_admission_receipt_boundary_refs_receipt_id_outer_admission_receipts_receipt_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "outer_admission_receipts" ("receipt_id") ON DELETE RESTRICT, CONSTRAINT "outer_admission_receipt_boundary_refs_family_check" CHECK ("outer_admission_receipt_boundary_refs"."family" IN ('attempt', 'disclosure')), CONSTRAINT "outer_admission_receipt_boundary_refs_ordinal_check" CHECK ("outer_admission_receipt_boundary_refs"."ordinal" >= 0));
--> statement-breakpoint
CREATE TABLE "outer_admission_receipts" ("receipt_id" text PRIMARY KEY NOT NULL, "schema_version" text NOT NULL, "ingress_id" text NOT NULL, "idempotency_key" text NOT NULL, "semantic_fingerprint" text NOT NULL, "source_kind" text NOT NULL, "source_space_id" text, "source_tree_owner_kind" text, "source_tree_owner_id" text, "source_mount_id" text, "source_mount_revision" integer, "source_root_id" text, "lineage_kind" text NOT NULL, "predecessor_receipt_id" text, "expected_predecessor_fingerprint" text, "correction_ref" text, "outcome_kind" text NOT NULL, "placement_kind" text, "placement_space_id" text, "delivery_kind" text, "cadence_ref" text, "authoring_address_id" text, "root_id" text, "task_id" text, "source_address_id" text, "source_task_id" text, "source_evidence_kind" text, "source_evidence_task_id" text, "source_evidence_id" text, "source_evidence_content_address" text, "dedicated_root_id" text, "dedicated_task_id" text, "task_disposition_kind" text, "task_disposition_task_id" text, "refusal_code" text, "refusal_reason" text, "decided_at" text NOT NULL, CONSTRAINT "outer_admission_receipts_source_root_fk" FOREIGN KEY ("source_root_id") REFERENCES "outer_tasks" ("task_id") ON DELETE RESTRICT, CONSTRAINT "outer_admission_receipts_predecessor_fk" FOREIGN KEY ("predecessor_receipt_id") REFERENCES "outer_admission_receipts" ("receipt_id") ON DELETE RESTRICT, CONSTRAINT "outer_admission_receipts_placement_space_fk" FOREIGN KEY ("placement_space_id") REFERENCES "outer_user_spaces" ("id") ON DELETE RESTRICT, CONSTRAINT "outer_admission_receipts_task_root_fk" FOREIGN KEY ("task_id", "root_id") REFERENCES "outer_tasks" ("task_id", "root_id") ON DELETE RESTRICT, CONSTRAINT "outer_admission_receipts_dedicated_task_root_fk" FOREIGN KEY ("dedicated_task_id", "dedicated_root_id") REFERENCES "outer_tasks" ("task_id", "root_id") ON DELETE RESTRICT, CONSTRAINT "outer_admission_receipts_authoring_address_fk" FOREIGN KEY ("authoring_address_id", "root_id", "task_id") REFERENCES "outer_authoring_addresses" ("authoring_address_id", "root_id", "task_id") ON DELETE RESTRICT, CONSTRAINT "outer_admission_receipts_source_address_task_fk" FOREIGN KEY ("source_address_id", "source_task_id") REFERENCES "outer_authoring_addresses" ("authoring_address_id", "task_id") ON DELETE RESTRICT, CONSTRAINT "outer_admission_receipts_version_check" CHECK ("outer_admission_receipts"."schema_version" = 'space-thread.v1'), CONSTRAINT "outer_admission_receipts_fingerprint_check" CHECK (length("outer_admission_receipts"."semantic_fingerprint") = 71 AND substr("outer_admission_receipts"."semantic_fingerprint", 1, 7) = 'sha256:' AND substr("outer_admission_receipts"."semantic_fingerprint", 8) NOT GLOB '*[^0-9a-f]*'), CONSTRAINT "outer_admission_receipts_source_shape_check" CHECK ((
        "outer_admission_receipts"."source_kind" IN ('main', 'space')
        AND "outer_admission_receipts"."source_space_id" IS NOT NULL
        AND "outer_admission_receipts"."source_tree_owner_kind" IS NOT NULL
        AND "outer_admission_receipts"."source_tree_owner_id" IS NOT NULL
        AND "outer_admission_receipts"."source_mount_id" IS NOT NULL
        AND "outer_admission_receipts"."source_mount_revision" >= 1
        AND "outer_admission_receipts"."source_root_id" IS NULL
      ) OR (
        "outer_admission_receipts"."source_kind" = 'root'
        AND "outer_admission_receipts"."source_space_id" IS NULL
        AND "outer_admission_receipts"."source_tree_owner_kind" IS NULL
        AND "outer_admission_receipts"."source_tree_owner_id" IS NULL
        AND "outer_admission_receipts"."source_mount_id" IS NULL
        AND "outer_admission_receipts"."source_mount_revision" IS NULL
        AND "outer_admission_receipts"."source_root_id" IS NOT NULL
      )), CONSTRAINT "outer_admission_receipts_lineage_check" CHECK ((
        "outer_admission_receipts"."lineage_kind" = 'original'
        AND "outer_admission_receipts"."predecessor_receipt_id" IS NULL
        AND "outer_admission_receipts"."expected_predecessor_fingerprint" IS NULL
        AND "outer_admission_receipts"."correction_ref" IS NULL
      ) OR (
        "outer_admission_receipts"."lineage_kind" = 'successor'
        AND "outer_admission_receipts"."predecessor_receipt_id" IS NOT NULL
        AND "outer_admission_receipts"."expected_predecessor_fingerprint" IS NOT NULL
        AND length("outer_admission_receipts"."expected_predecessor_fingerprint") = 71 AND substr("outer_admission_receipts"."expected_predecessor_fingerprint", 1, 7) = 'sha256:' AND substr("outer_admission_receipts"."expected_predecessor_fingerprint", 8) NOT GLOB '*[^0-9a-f]*'
        AND "outer_admission_receipts"."correction_ref" IS NOT NULL
      )), CONSTRAINT "outer_admission_receipts_no_consequence_check" CHECK ("outer_admission_receipts"."outcome_kind" <> 'refused' OR (
        "outer_admission_receipts"."authoring_address_id" IS NULL
        AND "outer_admission_receipts"."root_id" IS NULL
        AND "outer_admission_receipts"."task_id" IS NULL
        AND "outer_admission_receipts"."source_address_id" IS NULL
        AND "outer_admission_receipts"."source_task_id" IS NULL
        AND "outer_admission_receipts"."dedicated_root_id" IS NULL
        AND "outer_admission_receipts"."dedicated_task_id" IS NULL
      )), CONSTRAINT "outer_admission_receipts_outcome_shape_check" CHECK ((
        "outer_admission_receipts"."outcome_kind" = 'task_continuation'
        AND "outer_admission_receipts"."authoring_address_id" IS NOT NULL
        AND "outer_admission_receipts"."root_id" IS NOT NULL
        AND "outer_admission_receipts"."task_disposition_kind" = 'created_related'
        AND "outer_admission_receipts"."task_disposition_task_id" IS NOT NULL
      ) OR (
        "outer_admission_receipts"."outcome_kind" = 'dedicated_root'
        AND "outer_admission_receipts"."source_address_id" IS NOT NULL
        AND "outer_admission_receipts"."source_task_id" IS NOT NULL
        AND "outer_admission_receipts"."source_evidence_kind" IS NOT NULL
        AND "outer_admission_receipts"."source_evidence_task_id" = "outer_admission_receipts"."source_task_id"
        AND "outer_admission_receipts"."source_evidence_id" IS NOT NULL
        AND "outer_admission_receipts"."dedicated_root_id" IS NOT NULL
        AND "outer_admission_receipts"."dedicated_task_id" IS NOT NULL
      ) OR (
        "outer_admission_receipts"."outcome_kind" = 'refused'
        AND "outer_admission_receipts"."refusal_code" IN ('invalid_scope', 'unauthorized_scope', 'forged_address', 'stale_address', 'policy_refused', 'idempotency_conflict', 'admission_failed')
        AND "outer_admission_receipts"."refusal_reason" IS NOT NULL
      )), CONSTRAINT "outer_admission_receipts_accepted_policy_check" CHECK ("outer_admission_receipts"."outcome_kind" = 'refused' OR (
        "outer_admission_receipts"."placement_kind" = 'addressed'
        AND "outer_admission_receipts"."placement_space_id" IS NOT NULL
        AND "outer_admission_receipts"."delivery_kind" IN ('immediate', 'scheduled')
        AND ("outer_admission_receipts"."delivery_kind" = 'immediate' AND "outer_admission_receipts"."cadence_ref" IS NULL OR "outer_admission_receipts"."delivery_kind" = 'scheduled' AND "outer_admission_receipts"."cadence_ref" IS NOT NULL)
      )));
--> statement-breakpoint
CREATE TABLE "outer_admit_submission_commands" ("command_key" text PRIMARY KEY NOT NULL, "root_id" text NOT NULL, "scope_key" text NOT NULL, "idempotency_key" text NOT NULL, "command_fingerprint" text NOT NULL, "state_json" text NOT NULL, "created_at" text NOT NULL, "committed_at" text NOT NULL, CONSTRAINT "outer_admit_submission_commands_root_id_outer_tasks_task_id_fk" FOREIGN KEY ("root_id") REFERENCES "outer_tasks" ("task_id") ON DELETE CASCADE);
--> statement-breakpoint
CREATE TABLE "outer_app_connections" ("id" text PRIMARY KEY NOT NULL, "credential_authority_generation" integer NOT NULL DEFAULT 1, "person_id" text NOT NULL, "tenant_id" text, "app_id" text NOT NULL, "name" text NOT NULL, "app_version" text, "device_name" text, "scopes_json" text NOT NULL, "space_ids_json" text NOT NULL, "spaces_to_make_json" text NOT NULL, "status" text NOT NULL, "created_at" text NOT NULL, "updated_at" text NOT NULL, "revoked_at" text, "last_used_at" text, "token" text NOT NULL, "paired_device" integer NOT NULL DEFAULT 0);
--> statement-breakpoint
CREATE TABLE "outer_app_event_types" ("id" text PRIMARY KEY NOT NULL, "event_type_json" text NOT NULL, "created_at" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_app_pair_requests" ("id" text PRIMARY KEY NOT NULL, "person_id" text, "tenant_id" text, "app_id" text NOT NULL, "app_name" text NOT NULL, "app_version" text, "device_name" text, "requested_scopes_json" text NOT NULL, "requested_spaces_json" text NOT NULL, "approved_scopes_json" text NOT NULL, "approved_space_ids_json" text NOT NULL, "approved_spaces_to_make_json" text NOT NULL, "status" text NOT NULL, "connection_id" text, "created_at" text NOT NULL, "updated_at" text NOT NULL, "expires_at" text NOT NULL, "resolved_at" text);
--> statement-breakpoint
CREATE TABLE "outer_auth_sessions" ("id" text PRIMARY KEY NOT NULL, "user_id" text NOT NULL, "token_id" text, "created_at" text, "updated_at" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_authoring_address_evidence_refs" ("authoring_address_id" text NOT NULL, "ordinal" integer NOT NULL, "evidence_kind" text NOT NULL, "task_id" text NOT NULL, "evidence_id" text NOT NULL, "content_address" text, CONSTRAINT "outer_authoring_address_evidence_refs_pk" PRIMARY KEY ("authoring_address_id", "ordinal"), CONSTRAINT "outer_authoring_address_evidence_refs_address_task_fk" FOREIGN KEY ("authoring_address_id", "task_id") REFERENCES "outer_authoring_addresses" ("authoring_address_id", "task_id") ON DELETE RESTRICT, CONSTRAINT "outer_authoring_address_evidence_refs_ordinal_check" CHECK ("outer_authoring_address_evidence_refs"."ordinal" >= 0), CONSTRAINT "outer_authoring_address_evidence_refs_kind_check" CHECK ("outer_authoring_address_evidence_refs"."evidence_kind" IN ('fact', 'artifact', 'receipt', 'diagnostic', 'projection')), CONSTRAINT "outer_authoring_address_evidence_refs_content_check" CHECK ("outer_authoring_address_evidence_refs"."content_address" IS NULL OR length("outer_authoring_address_evidence_refs"."content_address") = 71 AND substr("outer_authoring_address_evidence_refs"."content_address", 1, 7) = 'sha256:' AND substr("outer_authoring_address_evidence_refs"."content_address", 8) NOT GLOB '*[^0-9a-f]*'));
--> statement-breakpoint
CREATE TABLE "outer_authoring_addresses" ("authoring_address_id" text PRIMARY KEY NOT NULL, "schema_version" text NOT NULL, "viewer_kind" text NOT NULL, "viewer_id" text NOT NULL, "source_kind" text NOT NULL, "source_root_id" text, "root_id" text NOT NULL, "task_id" text NOT NULL, "turn_id" text NOT NULL, "return_policy" text NOT NULL, "created_at" text NOT NULL, CONSTRAINT "outer_authoring_addresses_task_root_fk" FOREIGN KEY ("task_id", "root_id") REFERENCES "outer_tasks" ("task_id", "root_id") ON DELETE RESTRICT, CONSTRAINT "outer_authoring_addresses_version_check" CHECK ("outer_authoring_addresses"."schema_version" = 'space-thread.v1'), CONSTRAINT "outer_authoring_addresses_viewer_check" CHECK ("outer_authoring_addresses"."viewer_kind" IN ('context_identity', 'collective') AND length(trim("outer_authoring_addresses"."viewer_id")) > 0 AND "outer_authoring_addresses"."viewer_id" <> '__global__'), CONSTRAINT "outer_authoring_addresses_return_policy_check" CHECK ("outer_authoring_addresses"."return_policy" = 'reply_to_authoring_address'), CONSTRAINT "outer_authoring_addresses_source_shape_check" CHECK ("outer_authoring_addresses"."source_kind" = 'root' AND "outer_authoring_addresses"."source_root_id" = "outer_authoring_addresses"."root_id"));
--> statement-breakpoint
CREATE TABLE "outer_collective_contexts" ("collective_context_id" text PRIMARY KEY NOT NULL, "schema_version" text NOT NULL, "status" text NOT NULL, "context_json" text NOT NULL, "created_at" text NOT NULL, "updated_at" text NOT NULL, CONSTRAINT "outer_collective_contexts_schema_check" CHECK ("outer_collective_contexts"."schema_version" = 'collective-context.v1'), CONSTRAINT "outer_collective_contexts_id_check" CHECK (length("outer_collective_contexts"."collective_context_id") = 56 AND substr("outer_collective_contexts"."collective_context_id", 1, 4) = 'col_' AND substr("outer_collective_contexts"."collective_context_id", 5) NOT GLOB '*[^a-z2-7]*'), CONSTRAINT "outer_collective_contexts_status_check" CHECK ("outer_collective_contexts"."status" IN ('active', 'suspended', 'revoked')));
--> statement-breakpoint
CREATE TABLE "outer_collective_gateways" ("collective_context_id" text NOT NULL, "computer_id" text NOT NULL, "admin_enrolled" integer, "admin_signed_at" text, "admin_signature" text, "gateway_enrolled" integer, "gateway_signed_at" text, "gateway_signature" text, "owned_since" text, "ended_at" text, CONSTRAINT "outer_collective_gateways_pk" PRIMARY KEY ("collective_context_id", "computer_id"), CONSTRAINT "outer_collective_gateways_collective_fk" FOREIGN KEY ("collective_context_id") REFERENCES "outer_collective_contexts" ("collective_context_id") ON DELETE RESTRICT);
--> statement-breakpoint
CREATE TABLE "outer_collective_invites" ("invite_id" text PRIMARY KEY NOT NULL, "collective_context_id" text NOT NULL, "invitee_context_identity_id" text NOT NULL, "inviter_context_identity_id" text NOT NULL, "record_json" text NOT NULL, "invited_at" text NOT NULL, "issued_entry_id" text NOT NULL, CONSTRAINT "outer_collective_invites_collective_fk" FOREIGN KEY ("collective_context_id") REFERENCES "outer_collective_contexts" ("collective_context_id") ON DELETE RESTRICT);
--> statement-breakpoint
CREATE TABLE "outer_collective_memberships" ("membership_id" text PRIMARY KEY NOT NULL, "collective_context_id" text NOT NULL, "member_context_identity_id" text NOT NULL, "status" text NOT NULL, "admin" integer NOT NULL, "joined_at" text NOT NULL, "left_at" text, CONSTRAINT "outer_collective_memberships_collective_fk" FOREIGN KEY ("collective_context_id") REFERENCES "outer_collective_contexts" ("collective_context_id") ON DELETE RESTRICT, CONSTRAINT "outer_collective_memberships_status_check" CHECK ("outer_collective_memberships"."status" IN ('joined', 'left')), CONSTRAINT "outer_collective_memberships_lifecycle_check" CHECK (("outer_collective_memberships"."status" = 'joined' AND "outer_collective_memberships"."left_at" IS NULL) OR ("outer_collective_memberships"."status" = 'left' AND "outer_collective_memberships"."left_at" IS NOT NULL AND "outer_collective_memberships"."admin" = 0)));
--> statement-breakpoint
CREATE TABLE "outer_collective_policies" ("collective_context_id" text NOT NULL, "policy_json" text NOT NULL, "signed_at" text NOT NULL, "signature" text NOT NULL, CONSTRAINT "outer_collective_policies_pk" PRIMARY KEY ("collective_context_id"), CONSTRAINT "outer_collective_policies_collective_fk" FOREIGN KEY ("collective_context_id") REFERENCES "outer_collective_contexts" ("collective_context_id") ON DELETE RESTRICT);
--> statement-breakpoint
CREATE TABLE "outer_command_outbox" ("command_id" text PRIMARY KEY NOT NULL, "kind" text NOT NULL, "source_entry_id" text NOT NULL, "source_task_id" text, "target" text NOT NULL, "payload_json" text NOT NULL, "attempts" integer NOT NULL DEFAULT 0, "next_attempt_at" text NOT NULL, "first_attempt_at" text, "last_error" text, "created_at" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_computer_availability" ("computer_id" text NOT NULL, "hour_start_millis" integer NOT NULL, "reachable_millis" integer NOT NULL, CONSTRAINT "outer_computer_availability_computer_id_hour_start_millis_pk" PRIMARY KEY ("computer_id", "hour_start_millis"), CONSTRAINT "outer_computer_availability_hour_check" CHECK ("outer_computer_availability"."hour_start_millis" >= 0 AND "outer_computer_availability"."hour_start_millis" % 3600000 = 0), CONSTRAINT "outer_computer_availability_reachable_check" CHECK ("outer_computer_availability"."reachable_millis" >= 0 AND "outer_computer_availability"."reachable_millis" <= 3600000));
--> statement-breakpoint
CREATE TABLE "outer_computer_pair_requests" ("id" text PRIMARY KEY NOT NULL, "requester_computer_id" text NOT NULL, "requester_computer_json" text NOT NULL, "requester_key_id" text NOT NULL, "requester_public_key" text NOT NULL, "requester_recipient_key" text NOT NULL, "requester_gateway_url" text, "machine_id_hash" text, "status" text NOT NULL, "approved_pair_id" text, "created_at" text NOT NULL, "updated_at" text NOT NULL, "expires_at" text NOT NULL, "resolved_at" text);
--> statement-breakpoint
CREATE TABLE "outer_computer_plugin_setups" ("plugin_id" text PRIMARY KEY NOT NULL, "entry_json" text NOT NULL, "updated_at" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_computer_update_asks" ("computer_id" text PRIMARY KEY NOT NULL, "offered" text, "outcome" text NOT NULL, "asked_at_millis" integer NOT NULL, "tries" integer NOT NULL, "next_ask_at_millis" integer, CONSTRAINT "outer_computer_update_asks_outcome_check" CHECK ("outer_computer_update_asks"."outcome" IN ('accepted', 'refused', 'unanswered')), CONSTRAINT "outer_computer_update_asks_tries_check" CHECK ("outer_computer_update_asks"."tries" >= 1));
--> statement-breakpoint
CREATE TABLE "outer_content_collections" ("address" text PRIMARY KEY NOT NULL, "staged_at" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_content_mention_changes" ("sequence" integer PRIMARY KEY NOT NULL, "source" text NOT NULL, "holder" text NOT NULL, CONSTRAINT "outer_content_mention_changes_source_check" CHECK ("outer_content_mention_changes"."source" IN ('task', 'attempt', 'journal_content', 'command')));
--> statement-breakpoint
CREATE TABLE "outer_content_mentions" ("address" text NOT NULL, "source" text NOT NULL, "holder" text NOT NULL, CONSTRAINT "outer_content_mentions_address_source_holder_pk" PRIMARY KEY ("address", "source", "holder"), CONSTRAINT "outer_content_mentions_source_check" CHECK ("outer_content_mentions"."source" IN ('task', 'attempt', 'journal_content', 'command')));
--> statement-breakpoint
CREATE TABLE "outer_context_identities" ("context_identity_id" text PRIMARY KEY NOT NULL, "schema_version" text NOT NULL, "context_kind" text NOT NULL, "identity_json" text NOT NULL, "created_at" text NOT NULL, "updated_at" text NOT NULL, CONSTRAINT "outer_context_identities_schema_version_check" CHECK ("outer_context_identities"."schema_version" = 'context-identity.v2'), CONSTRAINT "outer_context_identities_kind_check" CHECK ("outer_context_identities"."context_kind" = 'person_context'), CONSTRAINT "outer_context_identities_id_check" CHECK (length("outer_context_identities"."context_identity_id") = 56 AND substr("outer_context_identities"."context_identity_id", 1, 4) = 'ctx_' AND substr("outer_context_identities"."context_identity_id", 5) NOT GLOB '*[^a-z2-7]*'));
--> statement-breakpoint
CREATE TABLE "outer_deleted_space_readers" ("space_id" text NOT NULL, "context_identity_id" text NOT NULL, CONSTRAINT "outer_deleted_space_readers_space_id_context_identity_id_pk" PRIMARY KEY ("space_id", "context_identity_id"));
--> statement-breakpoint
CREATE TABLE "outer_device_pairings" ("id" text PRIMARY KEY NOT NULL, "person_id" text NOT NULL, "kind" text NOT NULL, "code_hash" text NOT NULL, "status" text NOT NULL, "wrong_guesses" integer NOT NULL DEFAULT 0, "added_kind" text, "added_id" text, "added_name" text, "created_at" text NOT NULL, "updated_at" text NOT NULL, "expires_at" text NOT NULL, "used_at" text, CONSTRAINT "outer_device_pairings_kind_check" CHECK ("outer_device_pairings"."kind" IN ('client', 'computer')), CONSTRAINT "outer_device_pairings_status_check" CHECK ("outer_device_pairings"."status" IN ('waiting', 'used', 'expired', 'replaced', 'spent')), CONSTRAINT "outer_device_pairings_wrong_guesses_check" CHECK ("outer_device_pairings"."wrong_guesses" >= 0), CONSTRAINT "outer_device_pairings_added_check" CHECK (("outer_device_pairings"."status" = 'used') = ("outer_device_pairings"."added_id" IS NOT NULL AND "outer_device_pairings"."added_kind" IS NOT NULL AND "outer_device_pairings"."added_name" IS NOT NULL AND "outer_device_pairings"."used_at" IS NOT NULL)));
--> statement-breakpoint
CREATE TABLE "outer_execution_attempts" ("attempt_id" text PRIMARY KEY NOT NULL, "task_id" text NOT NULL, "number" integer NOT NULL, "place_id" text, "executor_id" text, "model_id" text, "effort" text, "speed" text, "goal_revision" text, "account" text, "computer_id" text NOT NULL, "prompt_ref" text, "grant_id" text, "started_at" text NOT NULL, "resumed_at" text, "waited_for" text, "waited_until" text, "harness_session" text, "place_session_opened" integer, "ended_at" text, "outcome" text, "result_ref" text, "view_json" text, CONSTRAINT "outer_execution_attempts_outcome_check" CHECK ("outer_execution_attempts"."outcome" IS NULL OR "outer_execution_attempts"."outcome" IN ('succeeded', 'waiting', 'stopped', 'failed', 'could-not-start', 'crashed', 'canceled')), CONSTRAINT "outer_execution_attempts_ended_check" CHECK (("outer_execution_attempts"."outcome" IS NULL) = ("outer_execution_attempts"."ended_at" IS NULL)));
--> statement-breakpoint
CREATE TABLE "outer_execution_dependencies" ("dependent_task_id" text NOT NULL, "source_task_id" text NOT NULL, "deadline" text, "created_at" text NOT NULL, CONSTRAINT "outer_execution_dependencies_dependent_task_id_source_task_id_pk" PRIMARY KEY ("dependent_task_id", "source_task_id"));
--> statement-breakpoint
CREATE TABLE "outer_execution_egress_decisions" ("decision_id" text PRIMARY KEY NOT NULL, "egress_attempt_id" text NOT NULL, "attempt_id" text NOT NULL, "cell_id" text NOT NULL, "policy_id" text NOT NULL, "policy_version" integer NOT NULL, "decision" text NOT NULL, "record_json" text NOT NULL, "decided_at" text NOT NULL, CONSTRAINT "outer_execution_egress_decisions_decision_check" CHECK ("outer_execution_egress_decisions"."decision" IN ('allow', 'deny')));
--> statement-breakpoint
CREATE TABLE "outer_execution_egress_receipts" ("receipt_id" text PRIMARY KEY NOT NULL, "egress_attempt_id" text NOT NULL, "decision_id" text NOT NULL, "attempt_id" text NOT NULL, "cell_id" text NOT NULL, "outcome" text NOT NULL, "record_json" text NOT NULL, "completed_at" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_execution_folder_uses" ("copy_id" text PRIMARY KEY NOT NULL, "task_id" text NOT NULL, "folder_id" text NOT NULL, "scope" text NOT NULL, "attempt_id" text, "computer_id" text NOT NULL, "path" text NOT NULL, "base_json" text NOT NULL, "sealed_version_id" text, "sealed_at" text, "created_at" text NOT NULL, "retired_at" text, CONSTRAINT "outer_execution_folder_uses_scope_check" CHECK (("outer_execution_folder_uses"."scope" = 'task' AND "outer_execution_folder_uses"."attempt_id" IS NULL) OR ("outer_execution_folder_uses"."scope" = 'attempt' AND "outer_execution_folder_uses"."attempt_id" IS NOT NULL)), CONSTRAINT "outer_execution_folder_uses_sealed_check" CHECK ("outer_execution_folder_uses"."sealed_version_id" IS NULL OR "outer_execution_folder_uses"."sealed_at" IS NOT NULL));
--> statement-breakpoint
CREATE TABLE "outer_execution_grants" ("grant_id" text PRIMARY KEY NOT NULL, "attempt_id" text NOT NULL, "tools_json" text NOT NULL, "folders_json" text NOT NULL, "model_route" text, "budgets_json" text NOT NULL, "authority_refs_json" text NOT NULL, "issued_at" text NOT NULL, CONSTRAINT "outer_execution_grants_attempt_id_outer_execution_attempts_attempt_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "outer_execution_attempts" ("attempt_id") ON DELETE RESTRICT);
--> statement-breakpoint
CREATE TABLE "outer_execution_harness_heads" ("task_id" text PRIMARY KEY NOT NULL, "entry_id" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_execution_inputs" ("task_id" text NOT NULL, "kind" text NOT NULL, "ref" text NOT NULL, "accept_order" integer NOT NULL, "state" text NOT NULL, "attempt_id" text, "meant_for" text, "consumed_at" text, CONSTRAINT "outer_execution_inputs_task_id_kind_ref_pk" PRIMARY KEY ("task_id", "kind", "ref"), CONSTRAINT "outer_execution_inputs_attempt_id_outer_execution_attempts_attempt_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "outer_execution_attempts" ("attempt_id") ON DELETE RESTRICT, CONSTRAINT "outer_execution_inputs_kind_check" CHECK ("outer_execution_inputs"."kind" IN ('turn', 'result', 'event', 'answer')), CONSTRAINT "outer_execution_inputs_state_check" CHECK ("outer_execution_inputs"."state" IN ('queued', 'consumed', 'withdrawn')), CONSTRAINT "outer_execution_inputs_consumer_check" CHECK (("outer_execution_inputs"."state" = 'consumed') = ("outer_execution_inputs"."attempt_id" IS NOT NULL)));
--> statement-breakpoint
CREATE TABLE "outer_execution_instances" ("instance_id" text PRIMARY KEY NOT NULL, "harness" text NOT NULL, "configuration_digest" text, "kept_for_task_id" text, "pool" text, "processes_json" text NOT NULL, "live_attempt_id" text, "last_used_at" text NOT NULL, CONSTRAINT "outer_execution_instances_owner_check" CHECK ("outer_execution_instances"."kept_for_task_id" IS NULL OR "outer_execution_instances"."pool" IS NULL));
--> statement-breakpoint
CREATE TABLE "outer_execution_stored_values" ("task_id" text NOT NULL, "key" text NOT NULL, "value_json" text NOT NULL, "attempt_id" text NOT NULL, "stored_at" text NOT NULL, CONSTRAINT "outer_execution_stored_values_task_id_key_pk" PRIMARY KEY ("task_id", "key"));
--> statement-breakpoint
CREATE TABLE "outer_execution_surface_gateway_generations" ("authority_id" text PRIMARY KEY NOT NULL, "runtime_id" text NOT NULL, "generation" integer NOT NULL, "started_at" text NOT NULL, "updated_at" text NOT NULL, "offer_generation_floor" integer NOT NULL DEFAULT 0, CONSTRAINT "outer_execution_surface_gateway_generations_generation_check" CHECK ("outer_execution_surface_gateway_generations"."generation" > 0));
--> statement-breakpoint
CREATE TABLE "outer_execution_surface_offer_fences" ("offer_id" text PRIMARY KEY NOT NULL, "target_computer_id" text NOT NULL, "generation" integer NOT NULL, "payload_sha256" text NOT NULL, "capacity_observation_content_address" text NOT NULL, "law_frontier_digest" text NOT NULL, "attempts" integer, "maximum_attempt_duration_ms" integer NOT NULL, "offer_json" text NOT NULL, "issued_at" text NOT NULL, "expires_at" text NOT NULL, "updated_at" text NOT NULL, CONSTRAINT "outer_execution_surface_offer_fences_generation_check" CHECK ("outer_execution_surface_offer_fences"."generation" > 0), CONSTRAINT "outer_execution_surface_offer_fences_capacity_check" CHECK (("outer_execution_surface_offer_fences"."attempts" IS NULL OR "outer_execution_surface_offer_fences"."attempts" >= 0) AND "outer_execution_surface_offer_fences"."maximum_attempt_duration_ms" > 0));
--> statement-breakpoint
CREATE TABLE "outer_execution_surface_offer_lifecycles" ("offer_id" text PRIMARY KEY NOT NULL, "authority_id" text NOT NULL, "target_computer_id" text NOT NULL, "gateway_generation" integer NOT NULL, "current_offer_generation" integer NOT NULL, "status" text NOT NULL, "observation_expires_at" text NOT NULL, "presence_expires_at" text NOT NULL, "withdrawal_content_address" text, "withdrawal_reason" text, "withdrawn_at" text, "updated_at" text NOT NULL, CONSTRAINT "outer_execution_surface_offer_lifecycles_authority_fk" FOREIGN KEY ("authority_id") REFERENCES "outer_execution_surface_gateway_generations" ("authority_id") ON DELETE RESTRICT, CONSTRAINT "outer_execution_surface_offer_lifecycles_generation_check" CHECK ("outer_execution_surface_offer_lifecycles"."gateway_generation" > 0 AND "outer_execution_surface_offer_lifecycles"."current_offer_generation" > 0), CONSTRAINT "outer_execution_surface_offer_lifecycles_status_check" CHECK ("outer_execution_surface_offer_lifecycles"."status" IN ('active', 'withdrawn')), CONSTRAINT "outer_execution_surface_offer_lifecycles_withdrawal_check" CHECK ((
        "outer_execution_surface_offer_lifecycles"."status" = 'active'
        AND "outer_execution_surface_offer_lifecycles"."withdrawal_content_address" IS NULL
        AND "outer_execution_surface_offer_lifecycles"."withdrawal_reason" IS NULL
        AND "outer_execution_surface_offer_lifecycles"."withdrawn_at" IS NULL
      ) OR (
        "outer_execution_surface_offer_lifecycles"."status" = 'withdrawn'
        AND "outer_execution_surface_offer_lifecycles"."withdrawal_content_address" IS NOT NULL
        AND "outer_execution_surface_offer_lifecycles"."withdrawal_reason" IS NOT NULL
        AND "outer_execution_surface_offer_lifecycles"."withdrawn_at" IS NOT NULL
      )));
--> statement-breakpoint
CREATE TABLE "outer_execution_surface_reservations" ("reservation_id" text PRIMARY KEY NOT NULL, "idempotency_key" text NOT NULL, "request_content_address" text NOT NULL, "receipt_content_address" text NOT NULL, "proposal_content_address" text NOT NULL, "binding_content_address" text NOT NULL, "target_computer_id" text NOT NULL, "offer_id" text NOT NULL, "offer_generation" integer NOT NULL, "offer_payload_sha256" text NOT NULL, "confinement_class" text, "operation_hash" text NOT NULL, "attempt_id" text NOT NULL, "task_seat_id" text NOT NULL, "task_seat_epoch" integer NOT NULL, "law_frontier_digest" text NOT NULL, "cpu_millis" integer NOT NULL, "memory_bytes" integer NOT NULL, "storage_bytes" integer NOT NULL, "concurrent_attempts" integer NOT NULL, "maximum_duration_ms" integer NOT NULL, "status" text NOT NULL, "request_json" text NOT NULL, "receipt_json" text NOT NULL, "issued_at" text NOT NULL, "expires_at" text NOT NULL, "updated_at" text NOT NULL, CONSTRAINT "outer_execution_surface_reservations_offer_fk" FOREIGN KEY ("offer_id") REFERENCES "outer_execution_surface_offer_fences" ("offer_id") ON DELETE RESTRICT, CONSTRAINT "outer_execution_surface_reservations_generation_check" CHECK ("outer_execution_surface_reservations"."offer_generation" > 0), CONSTRAINT "outer_execution_surface_reservations_seat_check" CHECK ("outer_execution_surface_reservations"."task_seat_epoch" > 0), CONSTRAINT "outer_execution_surface_reservations_resource_check" CHECK ("outer_execution_surface_reservations"."cpu_millis" > 0 AND "outer_execution_surface_reservations"."memory_bytes" > 0 AND "outer_execution_surface_reservations"."storage_bytes" > 0 AND "outer_execution_surface_reservations"."concurrent_attempts" > 0 AND "outer_execution_surface_reservations"."maximum_duration_ms" > 0), CONSTRAINT "outer_execution_surface_reservations_status_check" CHECK ("outer_execution_surface_reservations"."status" IN ('active', 'released', 'expired')), CONSTRAINT "outer_execution_surface_reservations_confinement_check" CHECK ("outer_execution_surface_reservations"."confinement_class" IS NULL OR "outer_execution_surface_reservations"."confinement_class" IN ('unconfined', 'kernel_confined', 'container_confined', 'vm_confined')));
--> statement-breakpoint
CREATE TABLE "outer_execution_surface_seat_resources" ("task_seat_id" text PRIMARY KEY NOT NULL, "task_id" text NOT NULL, "cpu_millis" integer NOT NULL, "memory_bytes" integer NOT NULL, "storage_bytes" integer NOT NULL, "concurrent_attempts" integer NOT NULL, "recorded_at" text NOT NULL, CONSTRAINT "outer_execution_surface_seat_resources_resource_check" CHECK ("outer_execution_surface_seat_resources"."cpu_millis" > 0 AND "outer_execution_surface_seat_resources"."memory_bytes" > 0 AND "outer_execution_surface_seat_resources"."storage_bytes" > 0 AND "outer_execution_surface_seat_resources"."concurrent_attempts" > 0));
--> statement-breakpoint
CREATE TABLE "outer_execution_turn_end_requests" ("attempt_id" text PRIMARY KEY NOT NULL, "task_id" text NOT NULL, "merge" integer NOT NULL, "settle" integer NOT NULL, "merge_options" text, "reply" text, "landed_turn" text, "requested_at" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_fleet_certified_computer_author_projections" ("fact_id" text PRIMARY KEY NOT NULL, "frontier_id" text NOT NULL, "context_identity_id" text NOT NULL, "computer_id" text NOT NULL, "law_frontier_digest" text NOT NULL, "certificate_ref" text NOT NULL, "certificate_digest" text NOT NULL, "generation" integer NOT NULL, "issued_at" text NOT NULL, "expires_at" text NOT NULL, "revoked_at" text, "identity_json" text NOT NULL, CONSTRAINT "outer_fleet_certified_computer_author_projection_fact_fk" FOREIGN KEY ("fact_id") REFERENCES "outer_fleet_facts" ("fact_id") ON DELETE CASCADE, CONSTRAINT "outer_fleet_certified_computer_author_projection_frontier_fk" FOREIGN KEY ("frontier_id") REFERENCES "outer_fleet_fact_frontiers" ("frontier_id") ON DELETE RESTRICT, CONSTRAINT "outer_fleet_certified_computer_author_projection_digest_check" CHECK (length("outer_fleet_certified_computer_author_projections"."law_frontier_digest") = 71 AND substr("outer_fleet_certified_computer_author_projections"."law_frontier_digest", 1, 7) = 'sha256:' AND substr("outer_fleet_certified_computer_author_projections"."law_frontier_digest", 8) NOT GLOB '*[^0-9a-f]*' AND length("outer_fleet_certified_computer_author_projections"."certificate_digest") = 71 AND substr("outer_fleet_certified_computer_author_projections"."certificate_digest", 1, 7) = 'sha256:' AND substr("outer_fleet_certified_computer_author_projections"."certificate_digest", 8) NOT GLOB '*[^0-9a-f]*'), CONSTRAINT "outer_fleet_certified_computer_author_projection_generation_check" CHECK ("outer_fleet_certified_computer_author_projections"."generation" >= 1), CONSTRAINT "outer_fleet_certified_computer_author_projection_validity_check" CHECK ("outer_fleet_certified_computer_author_projections"."expires_at" > "outer_fleet_certified_computer_author_projections"."issued_at"));
--> statement-breakpoint
CREATE TABLE "outer_fleet_certified_computer_author_transitions" ("fact_id" text PRIMARY KEY NOT NULL, "frontier_id" text NOT NULL, "context_identity_id" text NOT NULL, "computer_id" text NOT NULL, "law_frontier_digest" text NOT NULL, "transition_digest" text NOT NULL, "transition_kind" text NOT NULL, "prior_certificate_ref" text NOT NULL, "prior_certificate_digest" text NOT NULL, "prior_generation" integer NOT NULL, "next_certificate_ref" text, "next_certificate_digest" text, "next_generation" integer, "effective_at" text NOT NULL, "transition_json" text NOT NULL, CONSTRAINT "outer_fleet_certified_computer_author_transition_fact_fk" FOREIGN KEY ("fact_id") REFERENCES "outer_fleet_facts" ("fact_id") ON DELETE CASCADE, CONSTRAINT "outer_fleet_certified_computer_author_transition_frontier_fk" FOREIGN KEY ("frontier_id") REFERENCES "outer_fleet_fact_frontiers" ("frontier_id") ON DELETE RESTRICT, CONSTRAINT "outer_fleet_certified_computer_author_transition_digest_check" CHECK (length("outer_fleet_certified_computer_author_transitions"."law_frontier_digest") = 71 AND substr("outer_fleet_certified_computer_author_transitions"."law_frontier_digest", 1, 7) = 'sha256:' AND substr("outer_fleet_certified_computer_author_transitions"."law_frontier_digest", 8) NOT GLOB '*[^0-9a-f]*' AND length("outer_fleet_certified_computer_author_transitions"."transition_digest") = 71 AND substr("outer_fleet_certified_computer_author_transitions"."transition_digest", 1, 7) = 'sha256:' AND substr("outer_fleet_certified_computer_author_transitions"."transition_digest", 8) NOT GLOB '*[^0-9a-f]*' AND length("outer_fleet_certified_computer_author_transitions"."prior_certificate_digest") = 71 AND substr("outer_fleet_certified_computer_author_transitions"."prior_certificate_digest", 1, 7) = 'sha256:' AND substr("outer_fleet_certified_computer_author_transitions"."prior_certificate_digest", 8) NOT GLOB '*[^0-9a-f]*' AND ("outer_fleet_certified_computer_author_transitions"."next_certificate_digest" IS NULL OR length("outer_fleet_certified_computer_author_transitions"."next_certificate_digest") = 71 AND substr("outer_fleet_certified_computer_author_transitions"."next_certificate_digest", 1, 7) = 'sha256:' AND substr("outer_fleet_certified_computer_author_transitions"."next_certificate_digest", 8) NOT GLOB '*[^0-9a-f]*')), CONSTRAINT "outer_fleet_certified_computer_author_transition_generation_check" CHECK ("outer_fleet_certified_computer_author_transitions"."prior_generation" >= 1 AND (("outer_fleet_certified_computer_author_transitions"."transition_kind" = 'revoke' AND "outer_fleet_certified_computer_author_transitions"."next_generation" IS NULL AND "outer_fleet_certified_computer_author_transitions"."next_certificate_ref" IS NULL AND "outer_fleet_certified_computer_author_transitions"."next_certificate_digest" IS NULL) OR ("outer_fleet_certified_computer_author_transitions"."transition_kind" IN ('rotate', 'supersede') AND "outer_fleet_certified_computer_author_transitions"."next_generation" = "outer_fleet_certified_computer_author_transitions"."prior_generation" + 1 AND "outer_fleet_certified_computer_author_transitions"."next_certificate_ref" IS NOT NULL AND "outer_fleet_certified_computer_author_transitions"."next_certificate_digest" IS NOT NULL))));
--> statement-breakpoint
CREATE TABLE "outer_fleet_device_pairings" ("pairing_id" text PRIMARY KEY NOT NULL, "schema_version" text NOT NULL, "app_id" text NOT NULL, "device_id" text NOT NULL, "device_key_id" text NOT NULL, "device_public_key_json" text NOT NULL, "context_identity_id" text, "issuer_computer_id" text, "connection_id" text, "trust_presentation_json" text, "signed_grant_json" text, "signed_roster_json" text, "delivery_id" text, "delivery_digest" text, "grant_generation" integer NOT NULL, "revocation_revision" integer NOT NULL, "status" text NOT NULL, "created_at" text NOT NULL, "updated_at" text NOT NULL, "issued_at" text, "expires_at" text, "revoked_at" text, "disposed_at" text, CONSTRAINT "outer_fleet_device_pairings_context_fk" FOREIGN KEY ("context_identity_id") REFERENCES "outer_context_identities" ("context_identity_id") ON DELETE RESTRICT, CONSTRAINT "outer_fleet_device_pairings_schema_check" CHECK ("outer_fleet_device_pairings"."schema_version" = 'fleet-device-pairing-record.v1'), CONSTRAINT "outer_fleet_device_pairings_generation_check" CHECK ("outer_fleet_device_pairings"."grant_generation" >= 0 AND "outer_fleet_device_pairings"."revocation_revision" >= 0), CONSTRAINT "outer_fleet_device_pairings_status_check" CHECK ("outer_fleet_device_pairings"."status" IN ('requested', 'approved', 'revoked', 'disposed')), CONSTRAINT "outer_fleet_device_pairings_delivery_check" CHECK (("outer_fleet_device_pairings"."status" IN ('requested', 'disposed') AND "outer_fleet_device_pairings"."context_identity_id" IS NULL AND "outer_fleet_device_pairings"."connection_id" IS NULL AND "outer_fleet_device_pairings"."signed_grant_json" IS NULL AND "outer_fleet_device_pairings"."signed_roster_json" IS NULL AND "outer_fleet_device_pairings"."grant_generation" = 0) OR ("outer_fleet_device_pairings"."status" NOT IN ('requested', 'disposed') AND "outer_fleet_device_pairings"."context_identity_id" IS NOT NULL AND "outer_fleet_device_pairings"."issuer_computer_id" IS NOT NULL AND "outer_fleet_device_pairings"."connection_id" IS NOT NULL AND "outer_fleet_device_pairings"."trust_presentation_json" IS NOT NULL AND "outer_fleet_device_pairings"."signed_grant_json" IS NOT NULL AND "outer_fleet_device_pairings"."signed_roster_json" IS NOT NULL AND "outer_fleet_device_pairings"."delivery_id" IS NOT NULL AND "outer_fleet_device_pairings"."delivery_digest" IS NOT NULL AND "outer_fleet_device_pairings"."grant_generation" >= 1 AND "outer_fleet_device_pairings"."issued_at" IS NOT NULL AND "outer_fleet_device_pairings"."expires_at" IS NOT NULL)));
--> statement-breakpoint
CREATE TABLE "outer_fleet_device_proof_nonces" ("nonce_digest" text PRIMARY KEY NOT NULL, "context_identity_id" text NOT NULL, "grant_id" text NOT NULL, "grant_generation" integer NOT NULL, "device_id" text NOT NULL, "device_key_id" text NOT NULL, "entry_computer_id" text NOT NULL, "proof_id" text NOT NULL, "issued_at" text NOT NULL, "expires_at" text NOT NULL, "consumed_at" text NOT NULL, CONSTRAINT "outer_fleet_device_proof_generation_check" CHECK ("outer_fleet_device_proof_nonces"."grant_generation" >= 1), CONSTRAINT "outer_fleet_device_proof_digest_check" CHECK ("outer_fleet_device_proof_nonces"."nonce_digest" GLOB 'sha256:*' AND length("outer_fleet_device_proof_nonces"."nonce_digest") = 71));
--> statement-breakpoint
CREATE TABLE "outer_fleet_fact_author_sequences" ("context_identity_id" text NOT NULL, "author_principal_id" text NOT NULL, "author_computer_id" text NOT NULL, "stream_id" text NOT NULL, "contiguous_sequence" integer NOT NULL, "contiguous_fact_id" text NOT NULL, "updated_at" text NOT NULL, CONSTRAINT "outer_fleet_fact_author_sequences_context_identity_id_author_principal_id_author_computer_id_stream_id_pk" PRIMARY KEY ("context_identity_id", "author_principal_id", "author_computer_id", "stream_id"), CONSTRAINT "outer_fleet_fact_author_sequences_fact_fk" FOREIGN KEY ("contiguous_fact_id") REFERENCES "outer_fleet_facts" ("fact_id") ON DELETE RESTRICT, CONSTRAINT "outer_fleet_fact_author_sequences_value_check" CHECK ("outer_fleet_fact_author_sequences"."contiguous_sequence" >= 1));
--> statement-breakpoint
CREATE TABLE "outer_fleet_fact_causal_edges" ("fact_id" text NOT NULL, "parent_fact_id" text NOT NULL, CONSTRAINT "outer_fleet_fact_causal_edges_fact_id_parent_fact_id_pk" PRIMARY KEY ("fact_id", "parent_fact_id"), CONSTRAINT "outer_fleet_fact_causal_edges_fact_fk" FOREIGN KEY ("fact_id") REFERENCES "outer_fleet_facts" ("fact_id") ON DELETE CASCADE, CONSTRAINT "outer_fleet_fact_causal_edges_parent_fk" FOREIGN KEY ("parent_fact_id") REFERENCES "outer_fleet_facts" ("fact_id") ON DELETE RESTRICT, CONSTRAINT "outer_fleet_fact_causal_edges_no_self_check" CHECK ("outer_fleet_fact_causal_edges"."fact_id" <> "outer_fleet_fact_causal_edges"."parent_fact_id"));
--> statement-breakpoint
CREATE TABLE "outer_fleet_fact_entitlements" ("context_identity_id" text NOT NULL, "entitlement_id" text NOT NULL, "entitlement_revision" integer NOT NULL, "entitlement_digest" text NOT NULL, "scope_kind" text NOT NULL, "scope_identity_id" text NOT NULL, "law_frontier_digest" text NOT NULL, "revocation_frontier_digest" text NOT NULL, CONSTRAINT "outer_fleet_fact_entitlements_context_identity_id_entitlement_id_entitlement_revision_entitlement_digest_pk" PRIMARY KEY ("context_identity_id", "entitlement_id", "entitlement_revision", "entitlement_digest"));
--> statement-breakpoint
CREATE TABLE "outer_fleet_fact_equivocations" ("evidence_id" text PRIMARY KEY NOT NULL, "context_identity_id" text NOT NULL, "author_principal_id" text NOT NULL, "author_computer_id" text NOT NULL, "stream_id" text NOT NULL, "from_sequence" integer NOT NULL, "first_fact_id" text NOT NULL, "second_fact_id" text NOT NULL, "first_envelope_json" text NOT NULL, "second_envelope_json" text NOT NULL, "detected_at" text NOT NULL, CONSTRAINT "outer_fleet_fact_equivocations_integrity_check" CHECK (length("outer_fleet_fact_equivocations"."evidence_id") = 71 AND substr("outer_fleet_fact_equivocations"."evidence_id", 1, 7) = 'sha256:' AND substr("outer_fleet_fact_equivocations"."evidence_id", 8) NOT GLOB '*[^0-9a-f]*' AND length("outer_fleet_fact_equivocations"."first_fact_id") = 71 AND substr("outer_fleet_fact_equivocations"."first_fact_id", 1, 7) = 'sha256:' AND substr("outer_fleet_fact_equivocations"."first_fact_id", 8) NOT GLOB '*[^0-9a-f]*' AND length("outer_fleet_fact_equivocations"."second_fact_id") = 71 AND substr("outer_fleet_fact_equivocations"."second_fact_id", 1, 7) = 'sha256:' AND substr("outer_fleet_fact_equivocations"."second_fact_id", 8) NOT GLOB '*[^0-9a-f]*' AND "outer_fleet_fact_equivocations"."first_fact_id" <> "outer_fleet_fact_equivocations"."second_fact_id" AND "outer_fleet_fact_equivocations"."from_sequence" >= 1));
--> statement-breakpoint
CREATE TABLE "outer_fleet_fact_frontier_members" ("frontier_id" text NOT NULL, "fact_id" text NOT NULL, "closure" text, CONSTRAINT "outer_fleet_fact_frontier_members_frontier_id_fact_id_pk" PRIMARY KEY ("frontier_id", "fact_id"), CONSTRAINT "outer_fleet_fact_frontier_members_frontier_fk" FOREIGN KEY ("frontier_id") REFERENCES "outer_fleet_fact_frontiers" ("frontier_id") ON DELETE CASCADE, CONSTRAINT "outer_fleet_fact_frontier_members_fact_fk" FOREIGN KEY ("fact_id") REFERENCES "outer_fleet_facts" ("fact_id") ON DELETE RESTRICT);
--> statement-breakpoint
CREATE TABLE "outer_fleet_fact_frontiers" ("frontier_id" text PRIMARY KEY NOT NULL, "context_identity_id" text NOT NULL, "scope_kind" text NOT NULL, "scope_identity_id" text NOT NULL, "source_computer_id" text NOT NULL, "law_frontier_digest" text NOT NULL, "entitlement_frontier_digest" text NOT NULL, "admitted_set_digest" text NOT NULL, "frontier_json" text NOT NULL, "observed_at" text NOT NULL, CONSTRAINT "outer_fleet_fact_frontiers_digest_check" CHECK (length("outer_fleet_fact_frontiers"."frontier_id") = 71 AND substr("outer_fleet_fact_frontiers"."frontier_id", 1, 7) = 'sha256:' AND substr("outer_fleet_fact_frontiers"."frontier_id", 8) NOT GLOB '*[^0-9a-f]*' AND length("outer_fleet_fact_frontiers"."law_frontier_digest") = 71 AND substr("outer_fleet_fact_frontiers"."law_frontier_digest", 1, 7) = 'sha256:' AND substr("outer_fleet_fact_frontiers"."law_frontier_digest", 8) NOT GLOB '*[^0-9a-f]*' AND length("outer_fleet_fact_frontiers"."entitlement_frontier_digest") = 71 AND substr("outer_fleet_fact_frontiers"."entitlement_frontier_digest", 1, 7) = 'sha256:' AND substr("outer_fleet_fact_frontiers"."entitlement_frontier_digest", 8) NOT GLOB '*[^0-9a-f]*' AND length("outer_fleet_fact_frontiers"."admitted_set_digest") = 71 AND substr("outer_fleet_fact_frontiers"."admitted_set_digest", 1, 7) = 'sha256:' AND substr("outer_fleet_fact_frontiers"."admitted_set_digest", 8) NOT GLOB '*[^0-9a-f]*'));
--> statement-breakpoint
CREATE TABLE "outer_fleet_fact_streams" ("stream_number" integer PRIMARY KEY NOT NULL, "context_identity_id" text NOT NULL, "author_principal_id" text NOT NULL, "author_computer_id" text NOT NULL, "stream_id" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_fleet_facts" ("fact_id" text PRIMARY KEY NOT NULL, "payload_digest" text NOT NULL, "context_identity_id" text NOT NULL, "scope_kind" text NOT NULL, "scope_identity_id" text NOT NULL, "record_family" text NOT NULL, "record_schema_version" text NOT NULL, "record_ref" text NOT NULL, "author_principal_id" text NOT NULL, "author_computer_id" text NOT NULL, "stream_id" text NOT NULL, "stream_sequence" integer NOT NULL, "previous_fact_id" text, "seat_recovery_generation" integer, "seat_epoch" integer, "law_frontier_digest" text NOT NULL, "entitlement_id" text NOT NULL, "entitlement_revision" integer NOT NULL, "entitlement_digest" text NOT NULL, "entitlement_frontier_digest" text NOT NULL, "revocation_frontier_digest" text NOT NULL, "retention_class" text NOT NULL, "retention_policy_id" text NOT NULL, "retention_revision" integer NOT NULL, "retention_policy_digest" text NOT NULL, "required_durable_copies" integer NOT NULL, "envelope_json" text NOT NULL, "command_id" text, "root_id" text, "value_ref" text, "admitted_at" text NOT NULL, CONSTRAINT "outer_fleet_facts_identity_check" CHECK (length("outer_fleet_facts"."fact_id") = 71 AND substr("outer_fleet_facts"."fact_id", 1, 7) = 'sha256:' AND substr("outer_fleet_facts"."fact_id", 8) NOT GLOB '*[^0-9a-f]*' AND "outer_fleet_facts"."fact_id" = "outer_fleet_facts"."payload_digest"), CONSTRAINT "outer_fleet_facts_law_frontier_check" CHECK (length("outer_fleet_facts"."law_frontier_digest") = 71 AND substr("outer_fleet_facts"."law_frontier_digest", 1, 7) = 'sha256:' AND substr("outer_fleet_facts"."law_frontier_digest", 8) NOT GLOB '*[^0-9a-f]*' AND length("outer_fleet_facts"."entitlement_digest") = 71 AND substr("outer_fleet_facts"."entitlement_digest", 1, 7) = 'sha256:' AND substr("outer_fleet_facts"."entitlement_digest", 8) NOT GLOB '*[^0-9a-f]*' AND length("outer_fleet_facts"."entitlement_frontier_digest") = 71 AND substr("outer_fleet_facts"."entitlement_frontier_digest", 1, 7) = 'sha256:' AND substr("outer_fleet_facts"."entitlement_frontier_digest", 8) NOT GLOB '*[^0-9a-f]*' AND length("outer_fleet_facts"."revocation_frontier_digest") = 71 AND substr("outer_fleet_facts"."revocation_frontier_digest", 1, 7) = 'sha256:' AND substr("outer_fleet_facts"."revocation_frontier_digest", 8) NOT GLOB '*[^0-9a-f]*' AND length("outer_fleet_facts"."retention_policy_digest") = 71 AND substr("outer_fleet_facts"."retention_policy_digest", 1, 7) = 'sha256:' AND substr("outer_fleet_facts"."retention_policy_digest", 8) NOT GLOB '*[^0-9a-f]*'), CONSTRAINT "outer_fleet_facts_authority_revision_check" CHECK ("outer_fleet_facts"."entitlement_revision" >= 1 AND "outer_fleet_facts"."retention_revision" >= 1 AND "outer_fleet_facts"."required_durable_copies" BETWEEN 1 AND 16), CONSTRAINT "outer_fleet_facts_stream_sequence_check" CHECK ("outer_fleet_facts"."stream_sequence" >= 1 AND (("outer_fleet_facts"."stream_sequence" = 1 AND "outer_fleet_facts"."previous_fact_id" IS NULL) OR ("outer_fleet_facts"."stream_sequence" > 1 AND "outer_fleet_facts"."previous_fact_id" IS NOT NULL))));
--> statement-breakpoint
CREATE TABLE "outer_fleet_feed_cursors" ("pair_id" text PRIMARY KEY NOT NULL, "peer_computer_id" text NOT NULL, "run" text NOT NULL, "position" integer NOT NULL, "asked_json" text NOT NULL, "catch_up_json" text, "updated_at_millis" integer NOT NULL, CONSTRAINT "outer_fleet_feed_cursors_position_check" CHECK ("outer_fleet_feed_cursors"."position" >= 0));
--> statement-breakpoint
CREATE TABLE "outer_fleet_local_session_slots" ("slot_key" text PRIMARY KEY NOT NULL, "generation" integer NOT NULL, "source_generation" integer NOT NULL DEFAULT 0, "updated_at" text NOT NULL, CONSTRAINT "outer_fleet_local_session_slot_generation_check" CHECK ("outer_fleet_local_session_slots"."generation" >= 1), CONSTRAINT "outer_fleet_local_session_slot_source_generation_check" CHECK ("outer_fleet_local_session_slots"."source_generation" >= 0));
--> statement-breakpoint
CREATE TABLE "outer_fleet_local_sessions" ("session_id" text PRIMARY KEY NOT NULL, "schema_version" text NOT NULL, "slot_key" text NOT NULL, "token_digest" text NOT NULL, "principal_kind" text NOT NULL, "transport_class" text NOT NULL, "issuer_computer_id" text NOT NULL, "app_id" text NOT NULL, "app_connection_id" text NOT NULL, "source_generation" integer NOT NULL, "session_generation" integer NOT NULL, "signed_session_json" text NOT NULL, "boot_id" text NOT NULL, "status" text NOT NULL, "issued_at" text NOT NULL, "expires_at" text NOT NULL, "updated_at" text NOT NULL, "disposed_at" text, CONSTRAINT "outer_fleet_local_sessions_schema_check" CHECK ("outer_fleet_local_sessions"."schema_version" = 'fleet-local-session-record.v1'), CONSTRAINT "outer_fleet_local_sessions_principal_check" CHECK ("outer_fleet_local_sessions"."principal_kind" IN ('fleet_device', 'managed_workload')), CONSTRAINT "outer_fleet_local_sessions_transport_check" CHECK ("outer_fleet_local_sessions"."transport_class" IN ('http', 'socket')), CONSTRAINT "outer_fleet_local_sessions_status_check" CHECK ("outer_fleet_local_sessions"."status" IN ('active', 'disposed')), CONSTRAINT "outer_fleet_local_sessions_generation_check" CHECK ("outer_fleet_local_sessions"."source_generation" >= 1 AND "outer_fleet_local_sessions"."session_generation" >= 1), CONSTRAINT "outer_fleet_local_sessions_token_digest_check" CHECK ("outer_fleet_local_sessions"."token_digest" GLOB 'sha256:*' AND length("outer_fleet_local_sessions"."token_digest") = 71));
--> statement-breakpoint
CREATE TABLE "outer_fleet_local_socket_tickets" ("ticket_digest" text PRIMARY KEY NOT NULL, "session_id" text NOT NULL, "issuer_computer_id" text NOT NULL, "boot_id" text NOT NULL, "issued_at" text NOT NULL, "expires_at" text NOT NULL, "consumed_at" text, "disposed_at" text, CONSTRAINT "outer_fleet_local_socket_tickets_digest_check" CHECK ("outer_fleet_local_socket_tickets"."ticket_digest" GLOB 'sha256:*' AND length("outer_fleet_local_socket_tickets"."ticket_digest") = 71));
--> statement-breakpoint
CREATE TABLE "outer_fleet_merged_frontiers" ("frontier_id" text PRIMARY KEY NOT NULL, "source_frontier_ids_json" text NOT NULL, CONSTRAINT "outer_fleet_merged_frontiers_frontier_id_outer_fleet_fact_frontiers_frontier_id_fk" FOREIGN KEY ("frontier_id") REFERENCES "outer_fleet_fact_frontiers" ("frontier_id") ON DELETE RESTRICT);
--> statement-breakpoint
CREATE TABLE "outer_fleet_replica_bootstraps" ("pair_id" text NOT NULL, "owner_kind" text NOT NULL, "owner_identity_id" text NOT NULL, "owner_authority_json" text NOT NULL, "space_id" text NOT NULL, "issuer_computer_id" text NOT NULL, "local_computer_id" text NOT NULL, "pairing_digest" text NOT NULL, "bootstrap_digest" text NOT NULL, "issuer_author_frontier_id" text NOT NULL, "law_beneath_json" text, "admitted_at" text NOT NULL, CONSTRAINT "outer_fleet_replica_bootstraps_pair_id_owner_kind_owner_identity_id_space_id_pk" PRIMARY KEY ("pair_id", "owner_kind", "owner_identity_id", "space_id"), CONSTRAINT "outer_fleet_replica_bootstraps_issuer_author_frontier_id_outer_fleet_fact_frontiers_frontier_id_fk" FOREIGN KEY ("issuer_author_frontier_id") REFERENCES "outer_fleet_fact_frontiers" ("frontier_id") ON DELETE RESTRICT, CONSTRAINT "outer_fleet_replica_bootstrap_digests" CHECK (length("outer_fleet_replica_bootstraps"."pairing_digest") = 71 AND substr("outer_fleet_replica_bootstraps"."pairing_digest", 1, 7) = 'sha256:' AND substr("outer_fleet_replica_bootstraps"."pairing_digest", 8) NOT GLOB '*[^0-9a-f]*' AND length("outer_fleet_replica_bootstraps"."bootstrap_digest") = 71 AND substr("outer_fleet_replica_bootstraps"."bootstrap_digest", 1, 7) = 'sha256:' AND substr("outer_fleet_replica_bootstraps"."bootstrap_digest", 8) NOT GLOB '*[^0-9a-f]*'));
--> statement-breakpoint
CREATE TABLE "outer_fleet_space_credential_attempt_tokens" ("token_id" text PRIMARY KEY NOT NULL, "binding_json" text NOT NULL, "token_digest" text NOT NULL, "secret_ref" text NOT NULL, "provider_narrowing" text NOT NULL, "revoked_at" text);
--> statement-breakpoint
CREATE TABLE "outer_fleet_space_credential_installations" ("owner_id" text NOT NULL, "space_id" text NOT NULL, "credential_id" text NOT NULL, "computer_id" text NOT NULL, "revocation_generation" integer NOT NULL, "grant_fact_id" text NOT NULL, "envelope_fact_id" text NOT NULL, "recipient_key_fact_id" text NOT NULL, "secret_ref" text NOT NULL, "installed_at" text NOT NULL, CONSTRAINT "outer_fleet_space_credential_installations_owner_id_space_id_credential_id_computer_id_revocation_generation_pk" PRIMARY KEY ("owner_id", "space_id", "credential_id", "computer_id", "revocation_generation"));
--> statement-breakpoint
CREATE TABLE "outer_folder_commit_operation_items" ("item_id" text PRIMARY KEY NOT NULL, "operation_id" text NOT NULL, "folder_id" text NOT NULL, "kind_id" text NOT NULL, "expected_head_version_id" text NOT NULL, "prepared_version_id" text NOT NULL, "preparation_id" text, "status" text NOT NULL, "change_set_json" text NOT NULL, "settlement_receipt_json" text NOT NULL, "final_review_ref" text, "created_at" text NOT NULL, "updated_at" text NOT NULL, CONSTRAINT "outer_folder_commit_operation_items_operation_id_outer_folder_commit_operations_operation_id_fk" FOREIGN KEY ("operation_id") REFERENCES "outer_folder_commit_operations" ("operation_id") ON DELETE CASCADE, CONSTRAINT "outer_folder_commit_operation_items_folder_id_outer_space_folders_folder_id_fk" FOREIGN KEY ("folder_id") REFERENCES "outer_space_folders" ("folder_id") ON DELETE RESTRICT, CONSTRAINT "outer_folder_commit_operation_items_expected_head_version_id_outer_space_folder_versions_version_id_fk" FOREIGN KEY ("expected_head_version_id") REFERENCES "outer_space_folder_versions" ("version_id") ON DELETE RESTRICT, CONSTRAINT "outer_folder_commit_items_status_check" CHECK ("outer_folder_commit_operation_items"."status" IN ('prepared', 'cas_committed', 'finalizing', 'finalized', 'failed')));
--> statement-breakpoint
CREATE TABLE "outer_folder_commit_operations" ("operation_id" text PRIMARY KEY NOT NULL, "task_id" text NOT NULL, "idempotency_key" text NOT NULL, "status" text NOT NULL, "operation_json" text NOT NULL, "created_at" text NOT NULL, "updated_at" text NOT NULL, CONSTRAINT "outer_folder_commit_operations_task_id_outer_tasks_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "outer_tasks" ("task_id") ON DELETE CASCADE, CONSTRAINT "outer_folder_commit_status_check" CHECK ("outer_folder_commit_operations"."status" IN ('preparing', 'prepared', 'cas_committed', 'finalizing', 'conflicted', 'recovery_required', 'cleanup_pending', 'completed')));
--> statement-breakpoint
CREATE TABLE "outer_folder_commit_settings" ("folder_id" text PRIMARY KEY NOT NULL, "settings_json" text NOT NULL, "person_id" text, "read_at" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_folder_custodies" ("custody_id" text PRIMARY KEY NOT NULL, "folder_id" text NOT NULL, "kind_id" text NOT NULL, "provider_id" text NOT NULL, "custody_root" text NOT NULL, "status" text NOT NULL, "created_at" text NOT NULL, "updated_at" text NOT NULL, CONSTRAINT "outer_folder_custodies_folder_id_outer_space_folders_folder_id_fk" FOREIGN KEY ("folder_id") REFERENCES "outer_space_folders" ("folder_id") ON DELETE RESTRICT, CONSTRAINT "outer_folder_custodies_status_check" CHECK ("outer_folder_custodies"."status" IN ('preparing', 'ready', 'unavailable', 'revoked')));
--> statement-breakpoint
CREATE TABLE "outer_folder_fetch_grants" ("grant_id" text PRIMARY KEY NOT NULL, "token_digest" text NOT NULL, "folder_id" text NOT NULL, "folder_generation" integer NOT NULL, "folder_version_id" text NOT NULL, "space_id" text NOT NULL, "principal_json" text NOT NULL, "computer_id" text NOT NULL, "task_id" text, "binding_id" text, "allowed_refs_json" text NOT NULL, "allowed_operations_json" text NOT NULL, "status" text NOT NULL, "issued_at" text NOT NULL, "expires_at" text NOT NULL, "revoked_at" text, CONSTRAINT "outer_folder_fetch_grants_folder_id_outer_space_folders_folder_id_fk" FOREIGN KEY ("folder_id") REFERENCES "outer_space_folders" ("folder_id") ON DELETE CASCADE, CONSTRAINT "outer_folder_fetch_grants_space_id_outer_user_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "outer_user_spaces" ("id") ON DELETE CASCADE, CONSTRAINT "outer_folder_fetch_grants_task_id_outer_tasks_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "outer_tasks" ("task_id") ON DELETE RESTRICT, CONSTRAINT "outer_folder_fetch_grants_binding_id_outer_task_folder_bindings_binding_id_fk" FOREIGN KEY ("binding_id") REFERENCES "outer_task_folder_bindings" ("binding_id") ON DELETE RESTRICT, CONSTRAINT "outer_folder_fetch_grants_status_check" CHECK ("outer_folder_fetch_grants"."status" IN ('active', 'revoked', 'expired')), CONSTRAINT "outer_folder_fetch_grants_generation_check" CHECK ("outer_folder_fetch_grants"."folder_generation" >= 0), CONSTRAINT "outer_folder_fetch_grants_task_binding_check" CHECK (("outer_folder_fetch_grants"."task_id" IS NULL AND "outer_folder_fetch_grants"."binding_id" IS NULL) OR ("outer_folder_fetch_grants"."task_id" IS NOT NULL AND "outer_folder_fetch_grants"."binding_id" IS NOT NULL)));
--> statement-breakpoint
CREATE TABLE "outer_folder_provider_preparations" ("preparation_id" text PRIMARY KEY NOT NULL, "folder_id" text, "operation_id" text, "kind_id" text NOT NULL, "provider_id" text NOT NULL, "operation" text NOT NULL, "status" text NOT NULL, "preparation_json" text NOT NULL, "created_at" text NOT NULL, "updated_at" text NOT NULL, CONSTRAINT "outer_folder_provider_preparations_folder_id_outer_space_folders_folder_id_fk" FOREIGN KEY ("folder_id") REFERENCES "outer_space_folders" ("folder_id") ON DELETE RESTRICT, CONSTRAINT "outer_folder_provider_preparations_operation_id_outer_folder_commit_operations_operation_id_fk" FOREIGN KEY ("operation_id") REFERENCES "outer_folder_commit_operations" ("operation_id") ON DELETE RESTRICT, CONSTRAINT "outer_folder_provider_preparations_operation_check" CHECK ("outer_folder_provider_preparations"."operation" IN ('registration', 'settlement', 'action')), CONSTRAINT "outer_folder_provider_preparations_status_check" CHECK ("outer_folder_provider_preparations"."status" IN ('prepared', 'cas_committed', 'finalizing', 'completed', 'aborted', 'recovery_required')));
--> statement-breakpoint
CREATE TABLE "outer_folder_writer_leases" ("lease_id" text PRIMARY KEY NOT NULL, "folder_id" text NOT NULL, "task_id" text NOT NULL, "access" text NOT NULL, "generation" integer NOT NULL, "status" text NOT NULL, "acquired_at" text NOT NULL, "heartbeat_at" text NOT NULL, "expires_at" text NOT NULL, "released_at" text, CONSTRAINT "outer_folder_writer_leases_folder_id_outer_space_folders_folder_id_fk" FOREIGN KEY ("folder_id") REFERENCES "outer_space_folders" ("folder_id") ON DELETE CASCADE, CONSTRAINT "outer_folder_writer_leases_task_id_outer_tasks_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "outer_tasks" ("task_id") ON DELETE CASCADE, CONSTRAINT "outer_folder_writer_leases_access_check" CHECK ("outer_folder_writer_leases"."access" IN ('read_only', 'read_write')), CONSTRAINT "outer_folder_writer_leases_status_check" CHECK ("outer_folder_writer_leases"."status" IN ('active', 'released', 'expired', 'revoked')));
--> statement-breakpoint
CREATE TABLE "outer_gateway_starts" ("started_at" text PRIMARY KEY NOT NULL, "ready_at" text, "plugins_active_at" text);
--> statement-breakpoint
CREATE TABLE "outer_identity_location_bindings" ("binding_id" text PRIMARY KEY NOT NULL, "context_identity_id" text NOT NULL, "schema_version" text NOT NULL, "generation" integer NOT NULL, "location_kind" text NOT NULL, "local_auth_binding_ref" text, "status" text NOT NULL, "previous_binding_id" text, "binding_json" text NOT NULL, "bound_at" text NOT NULL, "authoritative_at" text, "ended_at" text, CONSTRAINT "outer_identity_location_bindings_identity_fk" FOREIGN KEY ("context_identity_id") REFERENCES "outer_context_identities" ("context_identity_id") ON DELETE RESTRICT, CONSTRAINT "outer_identity_location_bindings_local_auth_binding_fk" FOREIGN KEY ("local_auth_binding_ref") REFERENCES "outer_local_auth_context_bindings" ("local_auth_binding_ref") ON DELETE RESTRICT, CONSTRAINT "outer_identity_location_bindings_schema_version_check" CHECK ("outer_identity_location_bindings"."schema_version" = 'identity-location-binding.v1'), CONSTRAINT "outer_identity_location_bindings_generation_check" CHECK ("outer_identity_location_bindings"."generation" >= 1), CONSTRAINT "outer_identity_location_bindings_location_kind_check" CHECK ("outer_identity_location_bindings"."location_kind" IN ('local', 'remote')), CONSTRAINT "outer_identity_location_bindings_local_auth_ref_check" CHECK ((
        ("outer_identity_location_bindings"."location_kind" = 'local' AND "outer_identity_location_bindings"."local_auth_binding_ref" IS NOT NULL)
        OR ("outer_identity_location_bindings"."location_kind" = 'remote' AND "outer_identity_location_bindings"."local_auth_binding_ref" IS NULL)
      )), CONSTRAINT "outer_identity_location_bindings_status_check" CHECK ("outer_identity_location_bindings"."status" IN ('pending', 'authoritative', 'superseded', 'revoked', 'compromised')), CONSTRAINT "outer_identity_location_bindings_lifecycle_check" CHECK ((
        ("outer_identity_location_bindings"."status" = 'pending' AND "outer_identity_location_bindings"."authoritative_at" IS NULL AND "outer_identity_location_bindings"."ended_at" IS NULL)
        OR ("outer_identity_location_bindings"."status" = 'authoritative' AND "outer_identity_location_bindings"."authoritative_at" IS NOT NULL AND "outer_identity_location_bindings"."ended_at" IS NULL)
        OR ("outer_identity_location_bindings"."status" IN ('superseded', 'revoked', 'compromised') AND "outer_identity_location_bindings"."ended_at" IS NOT NULL)
      )));
--> statement-breakpoint
CREATE TABLE "outer_ingress_arrivals" ("arrival_id" text PRIMARY KEY NOT NULL, "owner_principal_ref" text NOT NULL, "source_instance_ref" text NOT NULL, "binding_scope_ref" text NOT NULL, "surface_fingerprint" text NOT NULL, "event" text NOT NULL, "identity_namespace" text NOT NULL, "external_event_id" text NOT NULL, "revision_id" text NOT NULL, "source_revision_fingerprint" text NOT NULL, "arrival_ordinal" integer NOT NULL UNIQUE, "content_fingerprint" text NOT NULL, "payload_digest" text NOT NULL, "subject" text, "received_at" text NOT NULL, "delivered_at" text, "arrival_json" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_ingress_refusals" ("refusal_id" text PRIMARY KEY NOT NULL, "kind" text NOT NULL, "owner_principal_ref" text, "arrival_id" text, "attempt_ref" text, "source_instance_ref" text, "payload_digest" text, "content_fingerprint" text NOT NULL, "recorded_at" text NOT NULL, "refusal_json" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_journal_content" ("digest" text PRIMARY KEY NOT NULL, "scope_kind" text NOT NULL, "scope_identity_id" text NOT NULL, "subject" text NOT NULL, "nonce" text NOT NULL, "value_json" text NOT NULL, "texts_json" text, CONSTRAINT "outer_journal_content_digest_check" CHECK (length("outer_journal_content"."digest") = 71 AND substr("outer_journal_content"."digest", 1, 7) = 'sha256:' AND substr("outer_journal_content"."digest", 8) NOT GLOB '*[^0-9a-f]*' AND json_valid("outer_journal_content"."value_json")));
--> statement-breakpoint
CREATE TABLE "outer_journal_holds" ("sequence" integer NOT NULL, "held_fact_id" text PRIMARY KEY NOT NULL, "record_family" text NOT NULL, "record_schema_version" text NOT NULL, "held_at" text NOT NULL, CONSTRAINT "outer_journal_holds_held_fact_id_outer_fleet_facts_fact_id_fk" FOREIGN KEY ("held_fact_id") REFERENCES "outer_fleet_facts" ("fact_id") ON DELETE RESTRICT, CONSTRAINT "outer_journal_holds_sequence_check" CHECK ("outer_journal_holds"."sequence" >= 1));
--> statement-breakpoint
CREATE TABLE "outer_journal_withheld_asks" ("pair_id" text NOT NULL, "space_id" text NOT NULL, "rule_id" text NOT NULL, "author_computer_id" text NOT NULL, "stream_id" text NOT NULL, "through_sequence" integer NOT NULL, "missing_from_sequence" integer, "spaces_json" text NOT NULL, "requests_json" text NOT NULL, "entitlement_inputs" text NOT NULL, "retry_at_millis" integer NOT NULL, "backoff_millis" integer NOT NULL, CONSTRAINT "outer_journal_withheld_asks_pair_id_space_id_rule_id_author_computer_id_stream_id_pk" PRIMARY KEY ("pair_id", "space_id", "rule_id", "author_computer_id", "stream_id"), CONSTRAINT "outer_journal_withheld_asks_sequence_check" CHECK ("outer_journal_withheld_asks"."through_sequence" >= 0 AND ("outer_journal_withheld_asks"."missing_from_sequence" IS NULL OR ("outer_journal_withheld_asks"."missing_from_sequence" >= 1 AND "outer_journal_withheld_asks"."missing_from_sequence" <= "outer_journal_withheld_asks"."through_sequence")) AND json_valid("outer_journal_withheld_asks"."spaces_json") AND json_valid("outer_journal_withheld_asks"."requests_json")));
--> statement-breakpoint
CREATE TABLE "outer_learned_mcp_tools" ("server_key" text NOT NULL, "target" text NOT NULL, "tools_json" text NOT NULL, CONSTRAINT "outer_learned_mcp_tools_server_key_target_pk" PRIMARY KEY ("server_key", "target"));
--> statement-breakpoint
CREATE TABLE "outer_legacy_auth_remediations" ("remediation_id" text PRIMARY KEY NOT NULL, "source_fingerprint" text NOT NULL, "source_class" text NOT NULL, "disposition" text NOT NULL, "record_json" text NOT NULL, "remediated_at" text NOT NULL, CONSTRAINT "outer_legacy_auth_remediations_disposition_check" CHECK ("outer_legacy_auth_remediations"."disposition" IN ('removed', 'rotation_required', 'reference_migrated', 'refused')));
--> statement-breakpoint
CREATE TABLE "outer_local_auth_context_bindings" ("local_auth_binding_ref" text PRIMARY KEY NOT NULL, "schema_version" text NOT NULL, "local_auth_user_id" text NOT NULL, "context_identity_id" text NOT NULL, "generation" integer NOT NULL, "status" text NOT NULL, "previous_local_auth_binding_ref" text, "binding_json" text NOT NULL, "bound_at" text NOT NULL, "ended_at" text, CONSTRAINT "outer_local_auth_context_bindings_user_fk" FOREIGN KEY ("local_auth_user_id") REFERENCES "outer_users" ("id") ON DELETE RESTRICT, CONSTRAINT "outer_local_auth_context_bindings_identity_fk" FOREIGN KEY ("context_identity_id") REFERENCES "outer_context_identities" ("context_identity_id") ON DELETE RESTRICT, CONSTRAINT "outer_local_auth_context_bindings_previous_fk" FOREIGN KEY ("previous_local_auth_binding_ref") REFERENCES "outer_local_auth_context_bindings" ("local_auth_binding_ref") ON DELETE RESTRICT, CONSTRAINT "outer_local_auth_context_bindings_schema_version_check" CHECK ("outer_local_auth_context_bindings"."schema_version" = 'local-auth-context-binding.v1'), CONSTRAINT "outer_local_auth_context_bindings_generation_check" CHECK ("outer_local_auth_context_bindings"."generation" >= 1), CONSTRAINT "outer_local_auth_context_bindings_status_check" CHECK ("outer_local_auth_context_bindings"."status" IN ('active', 'superseded', 'revoked')), CONSTRAINT "outer_local_auth_context_bindings_lifecycle_check" CHECK ((
        ("outer_local_auth_context_bindings"."status" = 'active' AND "outer_local_auth_context_bindings"."ended_at" IS NULL)
        OR ("outer_local_auth_context_bindings"."status" IN ('superseded', 'revoked') AND "outer_local_auth_context_bindings"."ended_at" IS NOT NULL)
      )), CONSTRAINT "outer_local_auth_context_bindings_predecessor_check" CHECK ((
        ("outer_local_auth_context_bindings"."generation" = 1 AND "outer_local_auth_context_bindings"."previous_local_auth_binding_ref" IS NULL)
        OR ("outer_local_auth_context_bindings"."generation" > 1 AND "outer_local_auth_context_bindings"."previous_local_auth_binding_ref" IS NOT NULL)
      )));
--> statement-breakpoint
CREATE TABLE "outer_model_graph_access_providers" ("revision_id" text NOT NULL, "access_provider_id" text NOT NULL, "access_provider_json" text NOT NULL, CONSTRAINT "outer_model_graph_access_providers_revision_id_access_provider_id_pk" PRIMARY KEY ("revision_id", "access_provider_id"));
--> statement-breakpoint
CREATE TABLE "outer_model_graph_models" ("revision_id" text NOT NULL, "model_id" text NOT NULL, "model_json" text NOT NULL, CONSTRAINT "outer_model_graph_models_revision_id_model_id_pk" PRIMARY KEY ("revision_id", "model_id"));
--> statement-breakpoint
CREATE TABLE "outer_model_graph_revisions" ("revision_id" text PRIMARY KEY NOT NULL, "provider_id" text NOT NULL, "graph_id" text NOT NULL, "source_plugin_id" text, "source_artifact_fingerprint" text, "model_count" integer NOT NULL, "access_provider_count" integer NOT NULL, "route_count" integer NOT NULL, "metadata_json" text, "refreshed_at" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_model_graph_routes" ("revision_id" text NOT NULL, "access_provider_id" text NOT NULL, "route_id" text NOT NULL, "route_json" text NOT NULL, CONSTRAINT "outer_model_graph_routes_revision_id_access_provider_id_route_id_pk" PRIMARY KEY ("revision_id", "access_provider_id", "route_id"));
--> statement-breakpoint
CREATE TABLE "outer_network_option_settings" ("plugin_id" text PRIMARY KEY NOT NULL, "on" integer, "settings_json" text NOT NULL, "updated_at" text NOT NULL, CONSTRAINT "outer_network_option_settings_on_check" CHECK ("outer_network_option_settings"."on" IS NULL OR "outer_network_option_settings"."on" IN (0, 1)));
--> statement-breakpoint
CREATE TABLE "outer_paired_app_upload_chunks" ("upload_id" text NOT NULL, "chunk_index" integer NOT NULL, "offset" integer NOT NULL, "byte_length" integer NOT NULL, "content_sha256" text NOT NULL, "created_at" text NOT NULL, CONSTRAINT "outer_paired_app_upload_chunks_upload_id_chunk_index_pk" PRIMARY KEY ("upload_id", "chunk_index"));
--> statement-breakpoint
CREATE TABLE "outer_paired_app_uploads" ("upload_id" text PRIMARY KEY NOT NULL, "idempotency_key" text NOT NULL, "person_id" text NOT NULL, "owner_principal_json" text NOT NULL, "connection_id" text NOT NULL, "space_id" text NOT NULL, "file_name" text NOT NULL, "media_type" text NOT NULL, "size_bytes" integer NOT NULL, "expected_content_sha256" text, "state" text NOT NULL, "received_bytes" integer NOT NULL, "next_chunk_index" integer NOT NULL, "content_sha256" text, "object_ref_json" text, "created_at" text NOT NULL, "updated_at" text NOT NULL, "completed_at" text, "expires_at" text NOT NULL, CONSTRAINT "outer_paired_app_uploads_state_check" CHECK ("outer_paired_app_uploads"."state" IN ('active', 'completed')));
--> statement-breakpoint
CREATE TABLE "outer_paired_computers" ("pair_id" text PRIMARY KEY NOT NULL, "person_id" text NOT NULL, "peer_computer_id" text NOT NULL, "peer_computer_json" text NOT NULL, "peer_key_id" text NOT NULL, "peer_public_key" text NOT NULL, "peer_recipient_key" text NOT NULL, "peer_gateway_url" text, "peer_pointer_json" text, "peer_addresses_json" text, "machine_id_hash" text, "approval" text NOT NULL, "status" text NOT NULL, "created_at" text NOT NULL, "updated_at" text NOT NULL, "revoked_at" text);
--> statement-breakpoint
CREATE TABLE "outer_physical_execution_receipts" ("receipt_id" text PRIMARY KEY NOT NULL, "schema_version" text NOT NULL, "launch_id" text NOT NULL, "cell_id" text NOT NULL, "provider_id" text NOT NULL, "custody" text NOT NULL, "record_json" text NOT NULL, "validated_at" text NOT NULL, CONSTRAINT "outer_physical_execution_receipts_version_check" CHECK ("outer_physical_execution_receipts"."schema_version" = 'physical-execution-receipt.v2'), CONSTRAINT "outer_physical_execution_receipts_custody_check" CHECK ("outer_physical_execution_receipts"."custody" = 'validator_constructed'));
--> statement-breakpoint
CREATE TABLE "outer_plugin_account_removals" ("account_id" text PRIMARY KEY NOT NULL, "person_id" text NOT NULL, "version" integer NOT NULL, "removed_at" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_plugin_accounts" ("account_id" text PRIMARY KEY NOT NULL, "person_id" text NOT NULL, "plugin_id" text NOT NULL, "identity" text NOT NULL, "label" text NOT NULL, "method_id" text NOT NULL, "secret_name" text NOT NULL, "scopes_json" text NOT NULL, "is_default" integer NOT NULL DEFAULT 0, "egress_only" integer NOT NULL DEFAULT 0, "problem" text, "provider_id" text, "family" text, "credential_type" text, "version" integer NOT NULL DEFAULT 1, "custody" text NOT NULL DEFAULT 'vault', "lent_by" text, "import_source" text, "received_from" text, "carried_from" text, "peer_login_id" text, "commit_name" text, "commit_email" text, "created_at" text NOT NULL, "updated_at" text NOT NULL, CONSTRAINT "outer_plugin_accounts_default_check" CHECK ("outer_plugin_accounts"."is_default" IN (0, 1)), CONSTRAINT "outer_plugin_accounts_egress_only_check" CHECK ("outer_plugin_accounts"."egress_only" IN (0, 1)), CONSTRAINT "outer_plugin_accounts_custody_check" CHECK ("outer_plugin_accounts"."custody" IN ('vault', 'computer', 'lent')));
--> statement-breakpoint
CREATE TABLE "outer_plugin_builds" ("plugin_id" text NOT NULL, "checksum" text NOT NULL, "trusted" integer NOT NULL, "previous_checksum" text, "previous_trusted" integer NOT NULL, "moved_at" text NOT NULL, CONSTRAINT "outer_plugin_builds_pk" PRIMARY KEY ("plugin_id"));
--> statement-breakpoint
CREATE TABLE "outer_plugin_data_deletions" ("plugin_id" text NOT NULL, "decided_at" text NOT NULL, "decided_by" text NOT NULL, "done_at" text, CONSTRAINT "outer_plugin_data_deletions_pk" PRIMARY KEY ("plugin_id", "decided_at"));
--> statement-breakpoint
CREATE TABLE "outer_plugin_installs" ("plugin_id" text NOT NULL, "installed" integer NOT NULL, "wanted_checksum" text, "decided_by" text NOT NULL, "decided_on" text NOT NULL, "decided_at" text NOT NULL, CONSTRAINT "outer_plugin_installs_pk" PRIMARY KEY ("plugin_id"));
--> statement-breakpoint
CREATE TABLE "outer_plugin_line_intents" ("space_id" text NOT NULL, "space_slug" text NOT NULL, "plugin_id" text NOT NULL, "wanted" integer NOT NULL, "waits_for_holder" integer NOT NULL, "person_id" text NOT NULL, "role" text NOT NULL, "computers_json" text, "grants_json" text, "decided_at" text NOT NULL, CONSTRAINT "outer_plugin_line_intents_pk" PRIMARY KEY ("space_id", "plugin_id"));
--> statement-breakpoint
CREATE TABLE "outer_plugin_version_answers" ("request_task_id" text PRIMARY KEY NOT NULL, CONSTRAINT "outer_plugin_version_answers_request_task_id_outer_request_task_projection_request_task_id_fk" FOREIGN KEY ("request_task_id") REFERENCES "outer_request_task_projection" ("request_task_id") ON UPDATE CASCADE ON DELETE CASCADE);
--> statement-breakpoint
CREATE TABLE "outer_processor_model_discoveries" ("person_id" text NOT NULL, "processor_id" text NOT NULL, "accounts" text NOT NULL, "result_json" text NOT NULL, "checked_at_millis" integer NOT NULL, CONSTRAINT "outer_processor_model_discoveries_person_id_processor_id_pk" PRIMARY KEY ("person_id", "processor_id"));
--> statement-breakpoint
CREATE TABLE "outer_provider_storage_kv" ("person_id" text NOT NULL, "plugin_id" text NOT NULL, "service_id" text NOT NULL, "scope" text NOT NULL, "space_id" text NOT NULL DEFAULT '', "namespace" text NOT NULL DEFAULT 'default', "key" text NOT NULL, "value_json" text NOT NULL, "updated_at" text NOT NULL, CONSTRAINT "outer_provider_storage_kv_person_id_plugin_id_service_id_scope_space_id_namespace_key_pk" PRIMARY KEY ("person_id", "plugin_id", "service_id", "scope", "space_id", "namespace", "key"));
--> statement-breakpoint
CREATE TABLE "outer_remote_transport_credentials" ("credential_id" text PRIMARY KEY NOT NULL, "binding_id" text NOT NULL, "context_identity_id" text NOT NULL, "inbound_credential_hash" text NOT NULL, "outbound_credential_secret_ref" text NOT NULL, "created_at" text NOT NULL, "revoked_at" text, CONSTRAINT "outer_remote_transport_credentials_binding_fk" FOREIGN KEY ("binding_id") REFERENCES "outer_identity_location_bindings" ("binding_id") ON DELETE RESTRICT, CONSTRAINT "outer_remote_transport_credentials_identity_fk" FOREIGN KEY ("context_identity_id") REFERENCES "outer_context_identities" ("context_identity_id") ON DELETE RESTRICT, CONSTRAINT "outer_remote_transport_credentials_hash_check" CHECK (length("outer_remote_transport_credentials"."inbound_credential_hash") = 71 AND substr("outer_remote_transport_credentials"."inbound_credential_hash", 1, 7) = 'sha256:' AND substr("outer_remote_transport_credentials"."inbound_credential_hash", 8) NOT GLOB '*[^0-9a-f]*'), CONSTRAINT "outer_remote_transport_credentials_secret_ref_check" CHECK (length(trim("outer_remote_transport_credentials"."outbound_credential_secret_ref")) > 0));
--> statement-breakpoint
CREATE TABLE "outer_request_task_projection" ("request_task_id" text PRIMARY KEY NOT NULL, "interaction_id" text NOT NULL UNIQUE, "addressing_json" text NOT NULL, "root_id" text NOT NULL, "task_id" text NOT NULL, "attempt_id" text, "person_id" text NOT NULL, "space_id" text NOT NULL, "kind" text NOT NULL, "status" text NOT NULL, "payload_json" text NOT NULL, "response_json" text, "created_at" text NOT NULL, "updated_at" text NOT NULL, CONSTRAINT "outer_request_task_projection_space_id_outer_user_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "outer_user_spaces" ("id") ON DELETE CASCADE, CONSTRAINT "outer_request_task_projection_status_check" CHECK ("outer_request_task_projection"."status" IN ('pending', 'resolved', 'expired')));
--> statement-breakpoint
CREATE TABLE "outer_resource_debits" ("debit_id" text PRIMARY KEY NOT NULL, "subject_kind" text NOT NULL, "person_id" text NOT NULL, "space_id" text, "thread_id" text, "run_id" text, "orchestration_run_id" text, "computer_id" text, "tokens" real, "input_tokens" real, "output_tokens" real, "reasoning_tokens" real, "fresh_tokens" real, "reused_tokens" real, "cache_write_tokens" real, "engine_tokens" real, "wall_clock_ms" real, "child_runs" real, "iterations" real, "occurred_at" text NOT NULL, "source" text NOT NULL, "evidence_json" text, "subject_metadata_json" text, "metadata_json" text, "created_at" text NOT NULL, "root_id" text, "task_id" text, "attempt_id" text, "attribution_schema_version" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_resource_price_tables" ("table_key" text PRIMARY KEY NOT NULL, "imported_at" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_resource_pricing_rates" ("rate_id" text PRIMARY KEY NOT NULL, "rate_version" integer NOT NULL DEFAULT 1, "provider_id" text NOT NULL, "model_id" text NOT NULL, "amount_dimension" text NOT NULL, "token_class" text NOT NULL, "unit" text NOT NULL, "currency" text NOT NULL, "unit_price_micros" integer NOT NULL, "effective_from" text NOT NULL, "effective_until" text, "source" text NOT NULL, "source_ref" text, "pricing_basis" text NOT NULL DEFAULT 'provider_list', "minimum_input_tokens" integer, "created_at" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_retention_deletion_receipts" ("receipt_id" text PRIMARY KEY NOT NULL, "job_id" text NOT NULL, "scope_kind" text NOT NULL, "space_id" text NOT NULL, "root_id" text, "receipt_json" text NOT NULL, "deleted_at" text NOT NULL, "expires_at" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_retention_jobs" ("job_id" text PRIMARY KEY NOT NULL, "idempotency_key" text NOT NULL, "scope_kind" text NOT NULL, "person_id" text NOT NULL, "space_id" text NOT NULL, "root_id" text, "trigger" text NOT NULL, "status" text NOT NULL, "policy_hash" text NOT NULL, "inventory_watermark" text NOT NULL, "request_json" text NOT NULL, "attempt" integer NOT NULL DEFAULT 0, "created_at" text NOT NULL, "updated_at" text NOT NULL, "next_attempt_at" text, "completed_at" text, "last_error_json" text, CONSTRAINT "outer_retention_jobs_scope_check" CHECK ("outer_retention_jobs"."scope_kind" IN ('task', 'root', 'task_set', 'space', 'user')), CONSTRAINT "outer_retention_jobs_status_check" CHECK ("outer_retention_jobs"."status" IN ('queued', 'rechecking', 'deleting', 'retrying', 'completed', 'failed_terminal')), CONSTRAINT "outer_retention_jobs_trigger_check" CHECK ("outer_retention_jobs"."trigger" IN ('scheduled', 'run_now', 'task_delete', 'space_delete', 'user_delete')));
--> statement-breakpoint
CREATE TABLE "outer_retention_managed_object_deletions" ("job_id" text NOT NULL, "participant_id" text NOT NULL, "store" text NOT NULL, "object_key" text NOT NULL, "content_address" text, "status" text NOT NULL, "created_at" text NOT NULL, "updated_at" text NOT NULL, CONSTRAINT "outer_retention_managed_object_deletions_job_id_participant_id_store_object_key_pk" PRIMARY KEY ("job_id", "participant_id", "store", "object_key"), CONSTRAINT "outer_retention_managed_object_deletions_job_id_outer_retention_jobs_job_id_fk" FOREIGN KEY ("job_id") REFERENCES "outer_retention_jobs" ("job_id") ON DELETE CASCADE, CONSTRAINT "outer_retention_managed_objects_status_check" CHECK ("outer_retention_managed_object_deletions"."status" IN ('staged', 'deleted', 'external_preserved', 'shared_preserved')));
--> statement-breakpoint
CREATE TABLE "outer_retention_participant_operations" ("job_id" text NOT NULL, "participant_id" text NOT NULL, "idempotency_key" text NOT NULL, "status" text NOT NULL, "state_json" text NOT NULL, "created_at" text NOT NULL, "updated_at" text NOT NULL, CONSTRAINT "outer_retention_participant_operations_job_id_participant_id_pk" PRIMARY KEY ("job_id", "participant_id"), CONSTRAINT "outer_retention_participant_operations_job_id_outer_retention_jobs_job_id_fk" FOREIGN KEY ("job_id") REFERENCES "outer_retention_jobs" ("job_id") ON DELETE CASCADE, CONSTRAINT "outer_retention_participant_operations_status_check" CHECK ("outer_retention_participant_operations"."status" IN ('prepared', 'completed')));
--> statement-breakpoint
CREATE TABLE "outer_retention_participant_receipts" ("job_id" text NOT NULL, "participant_id" text NOT NULL, "participant_version" text NOT NULL, "receipt_json" text NOT NULL, "recorded_at" text NOT NULL, CONSTRAINT "outer_retention_participant_receipts_job_id_participant_id_pk" PRIMARY KEY ("job_id", "participant_id"), CONSTRAINT "outer_retention_participant_receipts_job_id_outer_retention_jobs_job_id_fk" FOREIGN KEY ("job_id") REFERENCES "outer_retention_jobs" ("job_id") ON DELETE CASCADE);
--> statement-breakpoint
CREATE TABLE "outer_retention_previews" ("preview_token" text PRIMARY KEY NOT NULL, "kind" text NOT NULL, "person_id" text NOT NULL, "space_id" text NOT NULL, "declaration_hash" text NOT NULL, "policy_hash" text NOT NULL, "inventory_watermark" text NOT NULL, "preview_json" text NOT NULL, "proposed_policy_json" text, "created_at" text NOT NULL, "expires_at" text NOT NULL, "consumed_at" text, CONSTRAINT "outer_retention_previews_kind_check" CHECK ("outer_retention_previews"."kind" IN ('policy_update', 'space_deletion')));
--> statement-breakpoint
CREATE TABLE "outer_retention_stream_owners" ("stream_kind" text NOT NULL, "stream_id" text NOT NULL, "space_id" text NOT NULL, "root_id" text, "task_id" text, "bound_at" text NOT NULL, CONSTRAINT "outer_retention_stream_owners_stream_kind_stream_id_pk" PRIMARY KEY ("stream_kind", "stream_id"), CONSTRAINT "outer_retention_stream_owners_space_id_outer_user_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "outer_user_spaces" ("id") ON DELETE CASCADE, CONSTRAINT "outer_retention_stream_owners_root_id_outer_tasks_task_id_fk" FOREIGN KEY ("root_id") REFERENCES "outer_tasks" ("task_id") ON DELETE CASCADE, CONSTRAINT "outer_retention_stream_owners_task_id_outer_tasks_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "outer_tasks" ("task_id") ON DELETE CASCADE, CONSTRAINT "outer_retention_stream_owners_kind_check" CHECK (length(trim("outer_retention_stream_owners"."stream_kind")) > 0));
--> statement-breakpoint
CREATE TABLE "outer_root_folder_heads" ("root_id" text NOT NULL, "folder_id" text NOT NULL, "version_id" text NOT NULL, "head_revision" integer NOT NULL, "folder_generation" integer NOT NULL, "seeded_from_version_id" text NOT NULL, "origin_json" text NOT NULL, "created_at" text NOT NULL, "updated_at" text NOT NULL, CONSTRAINT "outer_root_folder_heads_pk" PRIMARY KEY ("root_id", "folder_id"), CONSTRAINT "outer_root_folder_heads_root_id_outer_tasks_task_id_fk" FOREIGN KEY ("root_id") REFERENCES "outer_tasks" ("task_id") ON DELETE RESTRICT, CONSTRAINT "outer_root_folder_heads_folder_id_outer_space_folders_folder_id_fk" FOREIGN KEY ("folder_id") REFERENCES "outer_space_folders" ("folder_id") ON DELETE RESTRICT, CONSTRAINT "outer_root_folder_heads_version_id_outer_space_folder_versions_version_id_fk" FOREIGN KEY ("version_id") REFERENCES "outer_space_folder_versions" ("version_id") ON DELETE RESTRICT, CONSTRAINT "outer_root_folder_heads_seeded_from_version_id_outer_space_folder_versions_version_id_fk" FOREIGN KEY ("seeded_from_version_id") REFERENCES "outer_space_folder_versions" ("version_id") ON DELETE RESTRICT, CONSTRAINT "outer_root_folder_heads_revision_check" CHECK ("outer_root_folder_heads"."head_revision" >= 1), CONSTRAINT "outer_root_folder_heads_generation_check" CHECK ("outer_root_folder_heads"."folder_generation" >= 0));
--> statement-breakpoint
CREATE TABLE "outer_root_folder_scope_revisions" ("revision_id" text PRIMARY KEY NOT NULL, "root_id" text NOT NULL, "sequence" integer NOT NULL, "scope_kind" text NOT NULL, "actor_json" text NOT NULL, "receipt_id" text NOT NULL, "source_key" text, "revision_json" text NOT NULL, "created_at" text NOT NULL, CONSTRAINT "outer_root_folder_scope_revisions_root_id_outer_tasks_task_id_fk" FOREIGN KEY ("root_id") REFERENCES "outer_tasks" ("task_id") ON DELETE CASCADE, CONSTRAINT "outer_root_folder_scope_kind_check" CHECK ("outer_root_folder_scope_revisions"."scope_kind" IN ('space_wide', 'restricted')), CONSTRAINT "outer_root_folder_scope_sequence_check" CHECK ("outer_root_folder_scope_revisions"."sequence" >= 1));
--> statement-breakpoint
CREATE TABLE "outer_root_responsibility_graph_revisions" ("root_id" text NOT NULL, "revision_id" text NOT NULL, "revision" integer NOT NULL, "expected_prior_head_revision_id" text, "root_goal_revision_id" text NOT NULL, "proposing_task_id" text NOT NULL, "proposal_id" text NOT NULL, "receipt_id" text NOT NULL, "command_id" text NOT NULL, "idempotency_key" text NOT NULL, "content_address" text NOT NULL, "committed_at" text NOT NULL, "revision_json" text NOT NULL, CONSTRAINT "outer_root_responsibility_graph_revisions_root_id_revision_id_pk" PRIMARY KEY ("root_id", "revision_id"), CONSTRAINT "outer_root_responsibility_graph_revisions_root_id_expected_prior_head_revision_id_outer_root_responsibility_graph_revisions_root_id_revision_id_fk" FOREIGN KEY ("root_id", "expected_prior_head_revision_id") REFERENCES "outer_root_responsibility_graph_revisions" ("root_id", "revision_id") ON DELETE RESTRICT, CONSTRAINT "outer_root_graph_revisions_parent_check" CHECK (("outer_root_responsibility_graph_revisions"."revision" = 1 AND "outer_root_responsibility_graph_revisions"."expected_prior_head_revision_id" IS NULL) OR ("outer_root_responsibility_graph_revisions"."revision" > 1 AND "outer_root_responsibility_graph_revisions"."expected_prior_head_revision_id" IS NOT NULL AND "outer_root_responsibility_graph_revisions"."expected_prior_head_revision_id" <> "outer_root_responsibility_graph_revisions"."revision_id")), CONSTRAINT "outer_root_graph_revisions_address_check" CHECK (length("outer_root_responsibility_graph_revisions"."content_address") = 71 AND substr("outer_root_responsibility_graph_revisions"."content_address", 1, 7) = 'sha256:' AND substr("outer_root_responsibility_graph_revisions"."content_address", 8) NOT GLOB '*[^0-9a-f]*'), CONSTRAINT "outer_root_graph_revisions_json_check" CHECK (json_valid("outer_root_responsibility_graph_revisions"."revision_json")));
--> statement-breakpoint
CREATE TABLE "outer_root_retention_erasure_admissions" ("root_id" text PRIMARY KEY NOT NULL, "job_id" text NOT NULL, "participant_id" text NOT NULL, "operation_idempotency_key" text NOT NULL, "job_idempotency_key" text NOT NULL, "person_id" text NOT NULL, "space_id" text NOT NULL, "policy_hash" text NOT NULL, "inventory_watermark" text NOT NULL, CONSTRAINT "outer_root_retention_erasure_admissions_job_id_outer_retention_jobs_job_id_fk" FOREIGN KEY ("job_id") REFERENCES "outer_retention_jobs" ("job_id") ON DELETE CASCADE, CONSTRAINT "outer_root_retention_erasure_participant_check" CHECK ("outer_root_retention_erasure_admissions"."participant_id" = 'core.execution-authority'));
--> statement-breakpoint
CREATE TABLE "outer_root_retention_states" ("root_id" text PRIMARY KEY NOT NULL, "terminal_at" text, "evaluated_at" text NOT NULL, "stale" integer NOT NULL DEFAULT 1, "evaluation_json" text, CONSTRAINT "outer_root_retention_states_root_id_outer_tasks_task_id_fk" FOREIGN KEY ("root_id") REFERENCES "outer_tasks" ("task_id") ON DELETE CASCADE);
--> statement-breakpoint
CREATE TABLE "outer_root_viewer_states" ("root_id" text NOT NULL, "viewer_principal_id" text NOT NULL, "revision" integer NOT NULL, "unread" integer NOT NULL, "viewed_through_evidence_ref_json" text, "selected_task_goal_ref_json" text, "inbox_settled" integer NOT NULL, "pinned" integer NOT NULL, "snoozed_until" text, "archived" integer NOT NULL, "hidden" integer NOT NULL, "updated_at" text NOT NULL, CONSTRAINT "outer_root_viewer_states_root_id_viewer_principal_id_pk" PRIMARY KEY ("root_id", "viewer_principal_id"), CONSTRAINT "outer_root_viewer_states_selection_check" CHECK ("outer_root_viewer_states"."selected_task_goal_ref_json" IS NULL OR json_valid("outer_root_viewer_states"."selected_task_goal_ref_json")), CONSTRAINT "outer_root_viewer_states_revision_check" CHECK ("outer_root_viewer_states"."revision" >= 1), CONSTRAINT "outer_root_viewer_states_flags_check" CHECK ("outer_root_viewer_states"."unread" IN (0, 1) AND "outer_root_viewer_states"."inbox_settled" IN (0, 1) AND "outer_root_viewer_states"."pinned" IN (0, 1) AND "outer_root_viewer_states"."archived" IN (0, 1) AND "outer_root_viewer_states"."hidden" IN (0, 1)), CONSTRAINT "outer_root_viewer_states_evidence_check" CHECK ("outer_root_viewer_states"."viewed_through_evidence_ref_json" IS NULL OR json_valid("outer_root_viewer_states"."viewed_through_evidence_ref_json")));
--> statement-breakpoint
CREATE TABLE "outer_runtime_auth_tokens" ("id" text PRIMARY KEY NOT NULL, "person_id" text NOT NULL, "name" text NOT NULL, "token_hash" text NOT NULL, "runtime_instance_id" text, "leased_by_token_id" text, "status" text NOT NULL, "expires_at" text NOT NULL, "created_at" text NOT NULL, "updated_at" text NOT NULL, "last_used_at" text, "revoked_at" text);
--> statement-breakpoint
CREATE TABLE "outer_runtime_event_receipts" ("event_id" text PRIMARY KEY NOT NULL, "person_id" text NOT NULL, "event_json" text NOT NULL, "recorded_at" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_runtime_events" ("event_id" text PRIMARY KEY NOT NULL, "occurred_at" text NOT NULL, "sequence" integer NOT NULL, "type" text NOT NULL, "person_id" text NOT NULL, "tenant_id" text, "source" text NOT NULL, "request_id" text NOT NULL, "run_id" text, "space_id" text, "thread_id" text, "chat_jid" text, "connection_id" text, "properties_json" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_runtime_pack_ambient_witnesses" ("witness_id" text PRIMARY KEY NOT NULL, "selected_computer_id" text NOT NULL, "pack_id" text NOT NULL, "provision_fingerprint" text NOT NULL, "witness_spec_id" text NOT NULL, "witness_fingerprint" text NOT NULL, "closure_fingerprint" text NOT NULL, "state" text NOT NULL, "summary_json" text NOT NULL, "private_payload_json" text NOT NULL, "observed_at" text NOT NULL, "validated_at" text NOT NULL, CONSTRAINT "outer_runtime_pack_ambient_witnesses_provision_fingerprint_outer_runtime_pack_provision_revisions_provision_fingerprint_fk" FOREIGN KEY ("provision_fingerprint") REFERENCES "outer_runtime_pack_provision_revisions" ("provision_fingerprint") ON DELETE RESTRICT, CONSTRAINT "outer_runtime_pack_ambient_witness_state_check" CHECK ("outer_runtime_pack_ambient_witnesses"."state" IN ('valid', 'changed', 'unsafe', 'incompatible', 'missing', 'revoked')));
--> statement-breakpoint
CREATE TABLE "outer_runtime_pack_computer_requests" ("request_id" text PRIMARY KEY NOT NULL, "idempotency_key" text NOT NULL, "request_digest" text NOT NULL, "request_json" text NOT NULL, "created_at" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_runtime_pack_convergence_operations" ("operation_id" text PRIMARY KEY NOT NULL, "selected_computer_id" text NOT NULL, "idempotency_key" text NOT NULL, "scope_kind" text NOT NULL, "scope_id" text NOT NULL, "composition_fingerprint" text NOT NULL, "product_policy_revision_id" text NOT NULL, "host_policy_revision_id" text NOT NULL, "target_key" text NOT NULL, "convergence_revision" integer NOT NULL, "state" text NOT NULL, "resolution_set_fingerprint" text, "failure_json" text, "created_at" text NOT NULL, "updated_at" text NOT NULL, CONSTRAINT "outer_runtime_pack_convergence_operations_product_policy_revision_id_outer_runtime_pack_policy_revisions_policy_revision_id_fk" FOREIGN KEY ("product_policy_revision_id") REFERENCES "outer_runtime_pack_policy_revisions" ("policy_revision_id") ON DELETE RESTRICT, CONSTRAINT "outer_runtime_pack_convergence_operations_host_policy_revision_id_outer_runtime_pack_policy_revisions_policy_revision_id_fk" FOREIGN KEY ("host_policy_revision_id") REFERENCES "outer_runtime_pack_policy_revisions" ("policy_revision_id") ON DELETE RESTRICT, CONSTRAINT "outer_runtime_pack_convergence_revision_check" CHECK ("outer_runtime_pack_convergence_operations"."convergence_revision" >= 1), CONSTRAINT "outer_runtime_pack_convergence_state_check" CHECK ("outer_runtime_pack_convergence_operations"."state" IN ('available', 'acquisition_required', 'acquiring', 'manual_install_required', 'offline', 'incompatible', 'unwitnessable', 'corrupt', 'revoked', 'unavailable')));
--> statement-breakpoint
CREATE TABLE "outer_runtime_pack_operation_roots" ("operation_root_id" text PRIMARY KEY NOT NULL, "operation_kind" text NOT NULL, "operation_id" text NOT NULL, "selected_computer_id" text NOT NULL, "resolution_set_id" text NOT NULL, "state" text NOT NULL, "created_at" text NOT NULL, "released_at" text, CONSTRAINT "outer_runtime_pack_operation_roots_resolution_set_id_outer_runtime_pack_resolution_sets_resolution_set_id_fk" FOREIGN KEY ("resolution_set_id") REFERENCES "outer_runtime_pack_resolution_sets" ("resolution_set_id") ON DELETE RESTRICT, CONSTRAINT "outer_runtime_pack_operation_root_state_check" CHECK ("outer_runtime_pack_operation_roots"."state" IN ('live', 'recovery', 'released', 'revoked')));
--> statement-breakpoint
CREATE TABLE "outer_runtime_pack_policy_revisions" ("policy_revision_id" text PRIMARY KEY NOT NULL, "scope_kind" text NOT NULL, "scope_id" text NOT NULL, "policy_id" text NOT NULL, "revision" integer NOT NULL, "policy_fingerprint" text NOT NULL, "payload_json" text NOT NULL, "created_at" text NOT NULL, CONSTRAINT "outer_runtime_pack_policy_scope_check" CHECK ("outer_runtime_pack_policy_revisions"."scope_kind" IN ('product', 'host')), CONSTRAINT "outer_runtime_pack_policy_revision_check" CHECK ("outer_runtime_pack_policy_revisions"."revision" >= 1));
--> statement-breakpoint
CREATE TABLE "outer_runtime_pack_provision_revisions" ("provision_revision_id" text PRIMARY KEY NOT NULL, "pack_id" text NOT NULL, "version" text NOT NULL, "provider_id" text NOT NULL, "provider_artifact_fingerprint" text NOT NULL, "provision_fingerprint" text NOT NULL, "composition_fingerprint" text NOT NULL, "revision" integer NOT NULL, "payload_json" text NOT NULL, "revoked" integer NOT NULL DEFAULT 0, "admitted_at" text NOT NULL, CONSTRAINT "outer_runtime_pack_provision_revision_check" CHECK ("outer_runtime_pack_provision_revisions"."revision" >= 1));
--> statement-breakpoint
CREATE TABLE "outer_runtime_pack_realizations" ("realization_id" text PRIMARY KEY NOT NULL, "selected_computer_id" text NOT NULL, "pack_id" text NOT NULL, "provision_fingerprint" text NOT NULL, "mode" text NOT NULL, "target_key" text NOT NULL, "generation_fingerprint" text NOT NULL, "tree_fingerprint" text NOT NULL, "entrypoint_fingerprint" text NOT NULL, "resolved_version" text, "resolved_asset_url" text, "resolved_asset_bytes" integer, "resolved_asset_sha256" text, "resolved_digest_document_url" text, "resolved_digest_document_sha256" text, "state" text NOT NULL, "active" integer NOT NULL DEFAULT 0, "previous_realization_id" text, "verified_at" text NOT NULL, "created_at" text NOT NULL, CONSTRAINT "outer_runtime_pack_realizations_provision_fingerprint_outer_runtime_pack_provision_revisions_provision_fingerprint_fk" FOREIGN KEY ("provision_fingerprint") REFERENCES "outer_runtime_pack_provision_revisions" ("provision_fingerprint") ON DELETE RESTRICT, CONSTRAINT "outer_runtime_pack_realization_previous_fk" FOREIGN KEY ("previous_realization_id") REFERENCES "outer_runtime_pack_realizations" ("realization_id") ON DELETE RESTRICT, CONSTRAINT "outer_runtime_pack_realization_mode_check" CHECK ("outer_runtime_pack_realizations"."mode" = 'managed'), CONSTRAINT "outer_runtime_pack_realization_state_check" CHECK ("outer_runtime_pack_realizations"."state" IN ('staging', 'verified', 'active', 'rollback', 'quarantined', 'retired')), CONSTRAINT "outer_runtime_pack_realization_resolved_release_check" CHECK (("outer_runtime_pack_realizations"."resolved_version" IS NULL AND "outer_runtime_pack_realizations"."resolved_asset_url" IS NULL AND "outer_runtime_pack_realizations"."resolved_asset_bytes" IS NULL AND "outer_runtime_pack_realizations"."resolved_asset_sha256" IS NULL AND "outer_runtime_pack_realizations"."resolved_digest_document_url" IS NULL AND "outer_runtime_pack_realizations"."resolved_digest_document_sha256" IS NULL) OR ("outer_runtime_pack_realizations"."resolved_version" IS NOT NULL AND "outer_runtime_pack_realizations"."resolved_asset_url" IS NOT NULL AND "outer_runtime_pack_realizations"."resolved_asset_sha256" IS NOT NULL AND "outer_runtime_pack_realizations"."resolved_digest_document_url" IS NOT NULL AND "outer_runtime_pack_realizations"."resolved_digest_document_sha256" IS NOT NULL AND ("outer_runtime_pack_realizations"."resolved_asset_bytes" IS NULL OR "outer_runtime_pack_realizations"."resolved_asset_bytes" > 0))));
--> statement-breakpoint
CREATE TABLE "outer_runtime_pack_resolution_members" ("resolution_member_id" text PRIMARY KEY NOT NULL, "resolution_set_id" text NOT NULL, "ordinal" integer NOT NULL, "pack_id" text NOT NULL, "version" text NOT NULL, "provision_fingerprint" text NOT NULL, "mode" text NOT NULL, "private_realization_ref" text NOT NULL, "witness_fingerprint" text NOT NULL, "entrypoints_json" text NOT NULL, "dependency_fingerprint" text NOT NULL, CONSTRAINT "outer_runtime_pack_resolution_members_resolution_set_id_outer_runtime_pack_resolution_sets_resolution_set_id_fk" FOREIGN KEY ("resolution_set_id") REFERENCES "outer_runtime_pack_resolution_sets" ("resolution_set_id") ON DELETE RESTRICT, CONSTRAINT "outer_runtime_pack_resolution_members_provision_fingerprint_outer_runtime_pack_provision_revisions_provision_fingerprint_fk" FOREIGN KEY ("provision_fingerprint") REFERENCES "outer_runtime_pack_provision_revisions" ("provision_fingerprint") ON DELETE RESTRICT, CONSTRAINT "outer_runtime_pack_resolution_member_mode_check" CHECK ("outer_runtime_pack_resolution_members"."mode" IN ('managed', 'ambient')), CONSTRAINT "outer_runtime_pack_resolution_member_ordinal_check" CHECK ("outer_runtime_pack_resolution_members"."ordinal" >= 0));
--> statement-breakpoint
CREATE TABLE "outer_runtime_pack_resolution_sets" ("resolution_set_id" text PRIMARY KEY NOT NULL, "selected_computer_id" text NOT NULL, "operation_id" text NOT NULL, "composition_fingerprint" text NOT NULL, "product_policy_revision_id" text NOT NULL, "host_policy_revision_id" text NOT NULL, "convergence_revision" integer NOT NULL, "resolution_set_fingerprint" text NOT NULL, "state" text NOT NULL, "created_at" text NOT NULL, CONSTRAINT "outer_runtime_pack_resolution_sets_operation_id_outer_runtime_pack_convergence_operations_operation_id_fk" FOREIGN KEY ("operation_id") REFERENCES "outer_runtime_pack_convergence_operations" ("operation_id") ON DELETE RESTRICT, CONSTRAINT "outer_runtime_pack_resolution_sets_product_policy_revision_id_outer_runtime_pack_policy_revisions_policy_revision_id_fk" FOREIGN KEY ("product_policy_revision_id") REFERENCES "outer_runtime_pack_policy_revisions" ("policy_revision_id") ON DELETE RESTRICT, CONSTRAINT "outer_runtime_pack_resolution_sets_host_policy_revision_id_outer_runtime_pack_policy_revisions_policy_revision_id_fk" FOREIGN KEY ("host_policy_revision_id") REFERENCES "outer_runtime_pack_policy_revisions" ("policy_revision_id") ON DELETE RESTRICT, CONSTRAINT "outer_runtime_pack_resolution_set_state_check" CHECK ("outer_runtime_pack_resolution_sets"."state" IN ('available', 'frozen', 'draining', 'revoked', 'released')));
--> statement-breakpoint
CREATE TABLE "outer_runtime_pack_revocations" ("revocation_id" text PRIMARY KEY NOT NULL, "scope_kind" text NOT NULL, "scope_ref" text NOT NULL, "revision" integer NOT NULL, "reason" text NOT NULL, "security_critical" integer NOT NULL DEFAULT 0, "created_at" text NOT NULL, CONSTRAINT "outer_runtime_pack_revocation_scope_check" CHECK ("outer_runtime_pack_revocations"."scope_kind" IN ('provider', 'provision', 'realization', 'witness', 'resolution-set', 'grant')), CONSTRAINT "outer_runtime_pack_revocation_revision_check" CHECK ("outer_runtime_pack_revocations"."revision" >= 1));
--> statement-breakpoint
CREATE TABLE "outer_runtime_pack_supply_selections" ("selection_id" text PRIMARY KEY NOT NULL, "selected_computer_id" text NOT NULL, "pack_id" text NOT NULL, "target_key" text NOT NULL, "target_json" text NOT NULL, "environment" text NOT NULL, "capability_kind" text NOT NULL, "capability_id" text NOT NULL, "capability_label" text NOT NULL, "entrypoint" text NOT NULL, "version_range" text NOT NULL, "reason" text NOT NULL, "selected_at" text NOT NULL, "updated_at" text NOT NULL, "last_outcome_state" text, "last_outcome_trigger" text, "last_resolved_version" text, "last_failure_code" text, "last_failure_message" text, "last_outcome_at" text, "released_at" text, CONSTRAINT "outer_runtime_pack_supply_selection_environment_check" CHECK ("outer_runtime_pack_supply_selections"."environment" IN ('local', 'remote')), CONSTRAINT "outer_runtime_pack_supply_selection_capability_check" CHECK ("outer_runtime_pack_supply_selections"."capability_kind" IN ('product', 'plugin')), CONSTRAINT "outer_runtime_pack_supply_selection_reason_check" CHECK ("outer_runtime_pack_supply_selections"."reason" IN ('user-action', 'plugin-enabled', 'plugin-active')), CONSTRAINT "outer_runtime_pack_supply_selection_outcome_check" CHECK (("outer_runtime_pack_supply_selections"."last_outcome_state" IS NULL AND "outer_runtime_pack_supply_selections"."last_outcome_trigger" IS NULL AND "outer_runtime_pack_supply_selections"."last_resolved_version" IS NULL AND "outer_runtime_pack_supply_selections"."last_failure_code" IS NULL AND "outer_runtime_pack_supply_selections"."last_failure_message" IS NULL AND "outer_runtime_pack_supply_selections"."last_outcome_at" IS NULL) OR ("outer_runtime_pack_supply_selections"."last_outcome_state" IN ('activated', 'retained', 'failed') AND "outer_runtime_pack_supply_selections"."last_outcome_trigger" IN ('user-selection', 'update-check') AND "outer_runtime_pack_supply_selections"."last_outcome_at" IS NOT NULL AND ("outer_runtime_pack_supply_selections"."last_failure_code" IS NULL) = ("outer_runtime_pack_supply_selections"."last_failure_message" IS NULL) AND ("outer_runtime_pack_supply_selections"."last_outcome_state" = 'activated') = ("outer_runtime_pack_supply_selections"."last_failure_code" IS NULL))));
--> statement-breakpoint
CREATE TABLE "outer_runtime_provider_availability" ("cache_key" text PRIMARY KEY NOT NULL, "space_id" text NOT NULL, "person_id" text NOT NULL, "kind" text NOT NULL, "provider_id" text NOT NULL, "available" integer NOT NULL, "reason" text, "updated_at" text NOT NULL, CONSTRAINT "outer_runtime_provider_availability_space_id_outer_user_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "outer_user_spaces" ("id") ON DELETE CASCADE, CONSTRAINT "outer_runtime_provider_availability_user_check" CHECK ("outer_runtime_provider_availability"."person_id" <> '__global__'));
--> statement-breakpoint
CREATE TABLE "outer_runtime_refresh_queue" ("id" text PRIMARY KEY NOT NULL, "person_id" text NOT NULL, "reason" text NOT NULL, "space_id" text, "plugin_ids_json" text, "created_at" text NOT NULL, "updated_at" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_schedule_root_lifts" ("task_id" text PRIMARY KEY NOT NULL, "space_id" text NOT NULL, "lifted_to" text);
--> statement-breakpoint
CREATE TABLE "outer_search_documents" ("document_key" integer PRIMARY KEY NOT NULL, "document_id" text NOT NULL, "source" text NOT NULL, "kind" text NOT NULL, "task_id" text NOT NULL, "entry_id" text, "scope_kind" text, "scope_identity_id" text, "subject" text, "content_digest" text, "evidence_id" text, "at" text NOT NULL, CONSTRAINT "outer_search_documents_source_check" CHECK (("outer_search_documents"."source" = 'journal' AND "outer_search_documents"."entry_id" IS NOT NULL AND "outer_search_documents"."scope_kind" IS NOT NULL AND "outer_search_documents"."scope_identity_id" IS NOT NULL AND "outer_search_documents"."subject" IS NOT NULL AND "outer_search_documents"."content_digest" IS NOT NULL AND "outer_search_documents"."evidence_id" IS NULL) OR ("outer_search_documents"."source" = 'evidence' AND "outer_search_documents"."evidence_id" IS NOT NULL AND "outer_search_documents"."entry_id" IS NULL AND "outer_search_documents"."scope_kind" IS NULL AND "outer_search_documents"."scope_identity_id" IS NULL AND "outer_search_documents"."subject" IS NULL AND "outer_search_documents"."content_digest" IS NULL) OR ("outer_search_documents"."source" = 'task' AND "outer_search_documents"."entry_id" IS NULL AND "outer_search_documents"."evidence_id" IS NULL AND "outer_search_documents"."scope_kind" IS NULL AND "outer_search_documents"."scope_identity_id" IS NULL AND "outer_search_documents"."subject" IS NULL AND "outer_search_documents"."content_digest" IS NULL)));
--> statement-breakpoint
CREATE TABLE "outer_search_postings" ("term" text NOT NULL, "document_key" integer NOT NULL, CONSTRAINT "outer_search_postings_term_document_key_pk" PRIMARY KEY ("term", "document_key"), CONSTRAINT "outer_search_postings_document_fk" FOREIGN KEY ("document_key") REFERENCES "outer_search_documents" ("document_key") ON DELETE CASCADE);
--> statement-breakpoint
CREATE TABLE "outer_secret_store_refs" ("ref" text PRIMARY KEY NOT NULL, "scope" text NOT NULL, "backend" text NOT NULL, "updated_at" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_server_settings" ("id" text PRIMARY KEY NOT NULL, "name" text, "self_signup_enabled" integer NOT NULL DEFAULT 0, "setup_completed_at" text, "host_owner_person_id" text);
--> statement-breakpoint
CREATE TABLE "outer_service_runtime_statuses" ("person_id" text NOT NULL, "space_id" text NOT NULL, "service_id" text NOT NULL, "status_key" text NOT NULL, "label" text NOT NULL, "state" text NOT NULL, "error" text, "last_triggered_at" text, "notice_json" text, "updated_at" text NOT NULL, CONSTRAINT "outer_service_runtime_statuses_person_id_space_id_service_id_status_key_pk" PRIMARY KEY ("person_id", "space_id", "service_id", "status_key"));
--> statement-breakpoint
CREATE TABLE "outer_space_bindings" ("key" text PRIMARY KEY NOT NULL, "space_id" text NOT NULL, "kind" text NOT NULL, "role" text, "item_id" text NOT NULL, "enabled" text NOT NULL, "settings_json" text, "updated_at" text NOT NULL, CONSTRAINT "outer_space_bindings_space_id_outer_user_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "outer_user_spaces" ("id") ON DELETE CASCADE);
--> statement-breakpoint
CREATE TABLE "outer_space_current_memberships" ("membership_id" text PRIMARY KEY NOT NULL, "membership_revision_id" text NOT NULL, "space_id" text NOT NULL, "principal_kind" text NOT NULL, "principal_id" text NOT NULL, "revision" integer NOT NULL, "fence" integer NOT NULL, "updated_at" text NOT NULL, CONSTRAINT "outer_space_current_membership_revision_fk" FOREIGN KEY ("membership_revision_id", "membership_id", "space_id", "revision") REFERENCES "outer_space_membership_revisions" ("membership_revision_id", "membership_id", "space_id", "revision") ON DELETE CASCADE, CONSTRAINT "outer_space_current_membership_fence_check" CHECK ("outer_space_current_memberships"."fence" >= 1));
--> statement-breakpoint
CREATE TABLE "outer_space_current_registrations" ("registration_id" text PRIMARY KEY NOT NULL, "registration_revision_id" text NOT NULL, "destination_space_id" text NOT NULL, "revision" integer NOT NULL, "fence" integer NOT NULL, "updated_at" text NOT NULL, CONSTRAINT "outer_space_current_registration_revision_fk" FOREIGN KEY ("registration_revision_id", "registration_id", "destination_space_id", "revision") REFERENCES "outer_space_registration_revisions" ("registration_revision_id", "registration_id", "destination_space_id", "revision") ON DELETE CASCADE, CONSTRAINT "outer_space_current_registration_fence_check" CHECK ("outer_space_current_registrations"."fence" >= 1));
--> statement-breakpoint
CREATE TABLE "outer_space_folder_credential_bindings" ("binding_id" text PRIMARY KEY NOT NULL, "folder_id" text NOT NULL, "space_id" text NOT NULL, "binding_kind" text NOT NULL, "opaque_ref_json" text NOT NULL, "host_credential_target_json" text, "status" text NOT NULL, "generation" integer NOT NULL, "created_at" text NOT NULL, "updated_at" text NOT NULL, "revoked_at" text, CONSTRAINT "outer_space_folder_credential_bindings_folder_id_outer_space_folders_folder_id_fk" FOREIGN KEY ("folder_id") REFERENCES "outer_space_folders" ("folder_id") ON DELETE CASCADE, CONSTRAINT "outer_space_folder_credential_bindings_space_id_outer_user_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "outer_user_spaces" ("id") ON DELETE CASCADE, CONSTRAINT "outer_space_folder_credentials_kind_check" CHECK ("outer_space_folder_credential_bindings"."binding_kind" IN ('secret_binding', 'app_connection', 'external_session')), CONSTRAINT "outer_space_folder_credentials_status_check" CHECK ("outer_space_folder_credential_bindings"."status" IN ('active', 'revoked', 'rebind_required')), CONSTRAINT "outer_space_folder_credentials_generation_check" CHECK ("outer_space_folder_credential_bindings"."generation" >= 0));
--> statement-breakpoint
CREATE TABLE "outer_space_folder_heads" ("folder_id" text PRIMARY KEY NOT NULL, "version_id" text NOT NULL, "generation" integer NOT NULL, "updated_at" text NOT NULL, CONSTRAINT "outer_space_folder_heads_folder_id_outer_space_folders_folder_id_fk" FOREIGN KEY ("folder_id") REFERENCES "outer_space_folders" ("folder_id") ON DELETE CASCADE, CONSTRAINT "outer_space_folder_heads_version_id_outer_space_folder_versions_version_id_fk" FOREIGN KEY ("version_id") REFERENCES "outer_space_folder_versions" ("version_id") ON DELETE RESTRICT, CONSTRAINT "outer_space_folder_heads_generation_check" CHECK ("outer_space_folder_heads"."generation" >= 0));
--> statement-breakpoint
CREATE TABLE "outer_space_folder_receipts" ("receipt_id" text PRIMARY KEY NOT NULL, "space_id" text NOT NULL, "folder_id" text, "task_id" text, "action" text NOT NULL, "disposition" text NOT NULL, "receipt_json" text NOT NULL, "occurred_at" text NOT NULL, CONSTRAINT "outer_space_folder_receipts_space_id_outer_user_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "outer_user_spaces" ("id") ON DELETE CASCADE, CONSTRAINT "outer_space_folder_receipts_folder_id_outer_space_folders_folder_id_fk" FOREIGN KEY ("folder_id") REFERENCES "outer_space_folders" ("folder_id") ON DELETE SET NULL, CONSTRAINT "outer_space_folder_receipts_task_id_outer_tasks_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "outer_tasks" ("task_id") ON DELETE SET NULL, CONSTRAINT "outer_space_folder_receipts_disposition_check" CHECK ("outer_space_folder_receipts"."disposition" IN ('completed', 'refused', 'failed')));
--> statement-breakpoint
CREATE TABLE "outer_space_folder_restrictions" ("restriction_id" text PRIMARY KEY NOT NULL, "folder_id" text NOT NULL, "space_id" text NOT NULL, "subject_kind" text NOT NULL, "subject_key" text NOT NULL, "effect" text NOT NULL, "status" text NOT NULL, "receipt_id" text NOT NULL, "restriction_json" text NOT NULL, "created_at" text NOT NULL, "revoked_at" text, CONSTRAINT "outer_space_folder_restrictions_folder_id_outer_space_folders_folder_id_fk" FOREIGN KEY ("folder_id") REFERENCES "outer_space_folders" ("folder_id") ON DELETE CASCADE, CONSTRAINT "outer_space_folder_restrictions_space_id_outer_user_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "outer_user_spaces" ("id") ON DELETE CASCADE, CONSTRAINT "outer_space_folder_restrictions_effect_check" CHECK ("outer_space_folder_restrictions"."effect" = 'deny'), CONSTRAINT "outer_space_folder_restrictions_subject_check" CHECK ("outer_space_folder_restrictions"."subject_kind" IN ('principal', 'space_member', 'grant_class')), CONSTRAINT "outer_space_folder_restrictions_status_check" CHECK ("outer_space_folder_restrictions"."status" IN ('active', 'revoked')));
--> statement-breakpoint
CREATE TABLE "outer_space_folder_versions" ("version_id" text PRIMARY KEY NOT NULL, "folder_id" text NOT NULL, "ordinal" integer NOT NULL, "folder_generation" integer NOT NULL, "parent_version_id" text, "kind_id" text NOT NULL, "descriptor_schema_version" text NOT NULL, "provider_protocol_version" text NOT NULL, "provider_artifact_fingerprint" text NOT NULL, "provider_ref_format_version" text NOT NULL, "provider_ref_digest" text NOT NULL, "provider_ref_json" text NOT NULL, "provider_attestation_json" text NOT NULL, "producer_task_id" text, "producer_root_id" text, "settlement_receipt_id" text NOT NULL, "restored_from_version_id" text, "rules_digest" text, "rules_revision" integer, "rules_text" text, "created_at" text NOT NULL, CONSTRAINT "outer_space_folder_versions_folder_id_outer_space_folders_folder_id_fk" FOREIGN KEY ("folder_id") REFERENCES "outer_space_folders" ("folder_id") ON DELETE RESTRICT, CONSTRAINT "outer_space_folder_versions_parent_fk" FOREIGN KEY ("parent_version_id") REFERENCES "outer_space_folder_versions" ("version_id") ON DELETE RESTRICT, CONSTRAINT "outer_space_folder_versions_ordinal_check" CHECK ("outer_space_folder_versions"."ordinal" >= 0));
--> statement-breakpoint
CREATE TABLE "outer_space_folders" ("folder_id" text PRIMARY KEY NOT NULL, "space_id" text NOT NULL, "family" text NOT NULL, "kind_id" text NOT NULL, "mention_handle" text NOT NULL, "display_name" text NOT NULL, "descriptor_json" text NOT NULL, "descriptor_schema_version" text NOT NULL, "provider_protocol_version" text NOT NULL, "provider_artifact_fingerprint" text NOT NULL, "provider_ref_format_version" text NOT NULL, "writer_policy" text NOT NULL, "boundary_requirement_json" text, "status" text NOT NULL, "generation" integer NOT NULL, "registered_by_json" text NOT NULL, "registration_receipt_id" text NOT NULL, "registered_at" text NOT NULL, "revocation_receipt_id" text, "revoked_at" text, "role" text, CONSTRAINT "outer_space_folders_space_id_outer_user_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "outer_user_spaces" ("id") ON DELETE CASCADE, CONSTRAINT "outer_space_folders_family_check" CHECK ("outer_space_folders"."family" = 'materializable_file_tree'), CONSTRAINT "outer_space_folders_status_check" CHECK ("outer_space_folders"."status" IN ('active', 'revoked')), CONSTRAINT "outer_space_folders_writer_policy_check" CHECK ("outer_space_folders"."writer_policy" IN ('none', 'serial', 'optimistic_cas')), CONSTRAINT "outer_space_folders_generation_check" CHECK ("outer_space_folders"."generation" >= 0), CONSTRAINT "outer_space_folders_revocation_check" CHECK (("outer_space_folders"."status" = 'active' AND "outer_space_folders"."revoked_at" IS NULL AND "outer_space_folders"."revocation_receipt_id" IS NULL) OR ("outer_space_folders"."status" = 'revoked' AND "outer_space_folders"."revoked_at" IS NOT NULL AND "outer_space_folders"."revocation_receipt_id" IS NOT NULL)));
--> statement-breakpoint
CREATE TABLE "outer_space_membership_revisions" ("membership_revision_id" text PRIMARY KEY NOT NULL, "schema_version" text NOT NULL, "membership_id" text NOT NULL, "space_id" text NOT NULL, "principal_kind" text NOT NULL, "principal_id" text NOT NULL, "revision" integer NOT NULL, "status" text NOT NULL, "created_at" text NOT NULL, "updated_at" text NOT NULL, "revoked_at" text, CONSTRAINT "outer_space_membership_revisions_space_id_outer_user_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "outer_user_spaces" ("id") ON DELETE CASCADE, CONSTRAINT "outer_space_membership_version_check" CHECK ("outer_space_membership_revisions"."schema_version" = 'space-membership.v1'), CONSTRAINT "outer_space_membership_principal_kind_check" CHECK ("outer_space_membership_revisions"."principal_kind" = 'context_identity'), CONSTRAINT "outer_space_membership_principal_check" CHECK (length(trim("outer_space_membership_revisions"."principal_id")) > 0 AND "outer_space_membership_revisions"."principal_id" <> '__global__'), CONSTRAINT "outer_space_membership_revision_check" CHECK ("outer_space_membership_revisions"."revision" >= 1), CONSTRAINT "outer_space_membership_status_check" CHECK ("outer_space_membership_revisions"."status" IN ('active', 'revoked')), CONSTRAINT "outer_space_membership_revocation_check" CHECK (("outer_space_membership_revisions"."status" = 'active' AND "outer_space_membership_revisions"."revoked_at" IS NULL) OR ("outer_space_membership_revisions"."status" = 'revoked' AND "outer_space_membership_revisions"."revoked_at" IS NOT NULL)), CONSTRAINT "outer_space_membership_time_check" CHECK ("outer_space_membership_revisions"."updated_at" >= "outer_space_membership_revisions"."created_at" AND ("outer_space_membership_revisions"."revoked_at" IS NULL OR "outer_space_membership_revisions"."revoked_at" >= "outer_space_membership_revisions"."created_at")));
--> statement-breakpoint
CREATE TABLE "outer_space_mount_removals" ("viewer_principal_id" text NOT NULL, "mount_id" text NOT NULL, "space_id" text NOT NULL, CONSTRAINT "outer_space_mount_removals_viewer_principal_id_mount_id_pk" PRIMARY KEY ("viewer_principal_id", "mount_id"));
--> statement-breakpoint
CREATE TABLE "outer_space_mounts" ("mount_id" text PRIMARY KEY NOT NULL, "schema_version" text NOT NULL, "viewer_principal_kind" text NOT NULL, "viewer_principal_id" text NOT NULL, "space_id" text NOT NULL, "parent_mount_id" text, "position" integer NOT NULL, "presentation_json" text NOT NULL, "revision" integer NOT NULL, "entry_id" text NOT NULL, "created_at" text NOT NULL, CONSTRAINT "outer_space_mounts_schema_version_check" CHECK ("outer_space_mounts"."schema_version" = 'space-refs.v1'), CONSTRAINT "outer_space_mounts_mount_id_check" CHECK (length(trim("outer_space_mounts"."mount_id")) > 0), CONSTRAINT "outer_space_mounts_viewer_kind_check" CHECK ("outer_space_mounts"."viewer_principal_kind" IN ('context_identity', 'collective')), CONSTRAINT "outer_space_mounts_viewer_id_check" CHECK (length(trim("outer_space_mounts"."viewer_principal_id")) > 0 AND "outer_space_mounts"."viewer_principal_id" <> '__global__'), CONSTRAINT "outer_space_mounts_position_check" CHECK ("outer_space_mounts"."position" >= 0), CONSTRAINT "outer_space_mounts_revision_check" CHECK ("outer_space_mounts"."revision" >= 1), CONSTRAINT "outer_space_mounts_not_self_parent_check" CHECK ("outer_space_mounts"."parent_mount_id" IS NULL OR "outer_space_mounts"."parent_mount_id" <> "outer_space_mounts"."mount_id"));
--> statement-breakpoint
CREATE TABLE "outer_space_registration_revisions" ("registration_revision_id" text PRIMARY KEY NOT NULL, "schema_version" text NOT NULL, "registration_id" text NOT NULL, "destination_space_id" text NOT NULL, "custody_space_id" text NOT NULL, "family" text NOT NULL, "revision" integer NOT NULL, "restriction_fingerprint" text NOT NULL, "visibility" text NOT NULL, "status" text NOT NULL, "folder_family" text, "folder_mention_handle" text, "folder_source_space_id" text, "folder_id" text, "folder_generation" integer, "folder_kind_id" text, "folder_descriptor_schema_version" text, "folder_version_id" text, "folder_custody_id" text, "folder_descriptor_fingerprint" text, "folder_provider_id" text, "folder_provider_protocol_version" text, "folder_provider_artifact_fingerprint" text, "folder_provider_ref_format_version" text, "folder_provider_ref_digest" text, "folder_provider_attestation_digest" text, "folder_version_policy" text, "folder_grant_receipt_id" text, "folder_approval_receipt_id" text, "folder_expires_at" text, "folder_revocation_receipt_id" text, "folder_fingerprint" text, "created_at" text NOT NULL, "updated_at" text NOT NULL, "revoked_at" text, CONSTRAINT "outer_space_registration_revisions_destination_space_id_outer_user_spaces_id_fk" FOREIGN KEY ("destination_space_id") REFERENCES "outer_user_spaces" ("id") ON DELETE CASCADE, CONSTRAINT "outer_space_registration_revisions_custody_space_id_outer_user_spaces_id_fk" FOREIGN KEY ("custody_space_id") REFERENCES "outer_user_spaces" ("id") ON DELETE RESTRICT, CONSTRAINT "outer_space_registration_version_check" CHECK ("outer_space_registration_revisions"."schema_version" = 'space-registration.v1'), CONSTRAINT "outer_space_registration_family_check" CHECK ("outer_space_registration_revisions"."family" = 'folder'), CONSTRAINT "outer_space_registration_revision_check" CHECK ("outer_space_registration_revisions"."revision" >= 1), CONSTRAINT "outer_space_registration_restriction_check" CHECK (length("outer_space_registration_revisions"."restriction_fingerprint") = 71 AND substr("outer_space_registration_revisions"."restriction_fingerprint", 1, 7) = 'sha256:' AND substr("outer_space_registration_revisions"."restriction_fingerprint", 8) NOT GLOB '*[^0-9a-f]*'), CONSTRAINT "outer_space_registration_visibility_check" CHECK ("outer_space_registration_revisions"."visibility" IN ('private', 'task', 'space', 'shared', 'administrator')), CONSTRAINT "outer_space_registration_status_check" CHECK ("outer_space_registration_revisions"."status" IN ('active', 'revoked')), CONSTRAINT "outer_space_registration_revocation_check" CHECK (("outer_space_registration_revisions"."status" = 'active' AND "outer_space_registration_revisions"."revoked_at" IS NULL) OR ("outer_space_registration_revisions"."status" = 'revoked' AND "outer_space_registration_revisions"."revoked_at" IS NOT NULL)), CONSTRAINT "outer_space_registration_time_check" CHECK ("outer_space_registration_revisions"."updated_at" >= "outer_space_registration_revisions"."created_at" AND ("outer_space_registration_revisions"."revoked_at" IS NULL OR "outer_space_registration_revisions"."revoked_at" >= "outer_space_registration_revisions"."created_at")), CONSTRAINT "outer_space_registration_source_stamp_check" CHECK ((
        "outer_space_registration_revisions"."family" = 'folder'
        AND "outer_space_registration_revisions"."folder_family" = 'materializable_file_tree'
        AND "outer_space_registration_revisions"."folder_mention_handle" IS NOT NULL
        AND "outer_space_registration_revisions"."folder_source_space_id" = "outer_space_registration_revisions"."custody_space_id"
        AND "outer_space_registration_revisions"."folder_id" IS NOT NULL
        AND "outer_space_registration_revisions"."folder_generation" IS NOT NULL AND "outer_space_registration_revisions"."folder_generation" >= 0
        AND "outer_space_registration_revisions"."folder_kind_id" IS NOT NULL
        AND "outer_space_registration_revisions"."folder_descriptor_schema_version" IS NOT NULL
        AND "outer_space_registration_revisions"."folder_descriptor_fingerprint" IS NOT NULL
        AND "outer_space_registration_revisions"."folder_provider_id" IS NOT NULL
        AND "outer_space_registration_revisions"."folder_provider_protocol_version" IS NOT NULL
        AND "outer_space_registration_revisions"."folder_provider_artifact_fingerprint" IS NOT NULL
        AND "outer_space_registration_revisions"."folder_provider_ref_format_version" IS NOT NULL
        AND "outer_space_registration_revisions"."folder_version_policy" IN ('exact_version', 'head_at_registration')
        AND "outer_space_registration_revisions"."folder_grant_receipt_id" IS NOT NULL
        AND "outer_space_registration_revisions"."folder_approval_receipt_id" IS NOT NULL
        AND "outer_space_registration_revisions"."folder_fingerprint" IS NOT NULL
        AND "outer_space_registration_revisions"."folder_version_id" IS NOT NULL
        AND "outer_space_registration_revisions"."folder_custody_id" IS NOT NULL
        AND "outer_space_registration_revisions"."folder_provider_ref_digest" IS NOT NULL
        AND "outer_space_registration_revisions"."folder_provider_attestation_digest" IS NOT NULL
        AND (("outer_space_registration_revisions"."status" = 'active' AND "outer_space_registration_revisions"."folder_revocation_receipt_id" IS NULL)
          OR ("outer_space_registration_revisions"."status" = 'revoked' AND "outer_space_registration_revisions"."folder_revocation_receipt_id" IS NOT NULL))
      )), CONSTRAINT "outer_space_registration_folder_fingerprint_check" CHECK ("outer_space_registration_revisions"."folder_descriptor_fingerprint" IS NULL OR (length("outer_space_registration_revisions"."folder_descriptor_fingerprint") = 71 AND substr("outer_space_registration_revisions"."folder_descriptor_fingerprint", 1, 7) = 'sha256:' AND substr("outer_space_registration_revisions"."folder_descriptor_fingerprint", 8) NOT GLOB '*[^0-9a-f]*')), CONSTRAINT "outer_space_registration_folder_provider_fingerprint_check" CHECK ("outer_space_registration_revisions"."folder_provider_artifact_fingerprint" IS NULL OR (length("outer_space_registration_revisions"."folder_provider_artifact_fingerprint") = 71 AND substr("outer_space_registration_revisions"."folder_provider_artifact_fingerprint", 1, 7) = 'sha256:' AND substr("outer_space_registration_revisions"."folder_provider_artifact_fingerprint", 8) NOT GLOB '*[^0-9a-f]*')), CONSTRAINT "outer_space_registration_folder_ref_digest_check" CHECK ("outer_space_registration_revisions"."folder_provider_ref_digest" IS NULL OR (length("outer_space_registration_revisions"."folder_provider_ref_digest") = 71 AND substr("outer_space_registration_revisions"."folder_provider_ref_digest", 1, 7) = 'sha256:' AND substr("outer_space_registration_revisions"."folder_provider_ref_digest", 8) NOT GLOB '*[^0-9a-f]*')), CONSTRAINT "outer_space_registration_folder_attestation_check" CHECK ("outer_space_registration_revisions"."folder_provider_attestation_digest" IS NULL OR (length("outer_space_registration_revisions"."folder_provider_attestation_digest") = 71 AND substr("outer_space_registration_revisions"."folder_provider_attestation_digest", 1, 7) = 'sha256:' AND substr("outer_space_registration_revisions"."folder_provider_attestation_digest", 8) NOT GLOB '*[^0-9a-f]*')), CONSTRAINT "outer_space_registration_folder_registration_fingerprint_check" CHECK ("outer_space_registration_revisions"."folder_fingerprint" IS NULL OR (length("outer_space_registration_revisions"."folder_fingerprint") = 71 AND substr("outer_space_registration_revisions"."folder_fingerprint", 1, 7) = 'sha256:' AND substr("outer_space_registration_revisions"."folder_fingerprint", 8) NOT GLOB '*[^0-9a-f]*')));
--> statement-breakpoint
CREATE TABLE "outer_space_vm_setup_statuses" ("space_id" text NOT NULL, "place_id" text NOT NULL, "state" text NOT NULL, "plan_digest" text, "assembled_digest" text, "boot_digest" text, "sections_json" text NOT NULL, "failed_section_json" text, "log" text NOT NULL, "log_truncated" integer NOT NULL, "egress_receipts_json" text NOT NULL, "launch_context_json" text, "built_at" text, "snapshot_ref" text, "updated_at" text NOT NULL, CONSTRAINT "outer_space_vm_setup_statuses_space_id_place_id_pk" PRIMARY KEY ("space_id", "place_id"), CONSTRAINT "outer_space_vm_setup_statuses_state_check" CHECK ("outer_space_vm_setup_statuses"."state" IN ('none', 'building', 'ready', 'failed', 'expired')), CONSTRAINT "outer_space_vm_setup_statuses_log_check" CHECK (length(CAST("outer_space_vm_setup_statuses"."log" AS BLOB)) <= 65536));
--> statement-breakpoint
CREATE TABLE "outer_task_cancellation_intents" ("command_key" text PRIMARY KEY NOT NULL, "task_id" text NOT NULL, "reason" text NOT NULL, "evidence_refs_json" text NOT NULL, "requested_at" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_task_erasures" ("task_id" text PRIMARY KEY NOT NULL, "root_id" text NOT NULL, "space_id" text NOT NULL, "subtree_task_id" text NOT NULL, "erased_at" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_task_folder_adoptions" ("task_id" text PRIMARY KEY NOT NULL, "folder" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_task_folder_bindings" ("binding_id" text PRIMARY KEY NOT NULL, "task_id" text NOT NULL, "root_id" text NOT NULL, "folder_id" text NOT NULL, "registration_id" text NOT NULL, "registration_revision" integer NOT NULL, "registration_destination_space_id" text NOT NULL, "registration_source_space_id" text NOT NULL, "registration_fingerprint" text NOT NULL, "root_scope_revision_id" text NOT NULL, "kind" text NOT NULL, "access" text, "base_version_id" text, "folder_generation" integer, "status" text NOT NULL, "grant_receipt_id" text NOT NULL, "binding_json" text NOT NULL, "created_at" text NOT NULL, "released_at" text, CONSTRAINT "outer_task_folder_bindings_task_id_outer_tasks_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "outer_tasks" ("task_id") ON DELETE CASCADE, CONSTRAINT "outer_task_folder_bindings_root_id_outer_tasks_task_id_fk" FOREIGN KEY ("root_id") REFERENCES "outer_tasks" ("task_id") ON DELETE CASCADE, CONSTRAINT "outer_task_folder_bindings_folder_id_outer_space_folders_folder_id_fk" FOREIGN KEY ("folder_id") REFERENCES "outer_space_folders" ("folder_id") ON DELETE RESTRICT, CONSTRAINT "outer_task_folder_bindings_root_scope_revision_id_outer_root_folder_scope_revisions_revision_id_fk" FOREIGN KEY ("root_scope_revision_id") REFERENCES "outer_root_folder_scope_revisions" ("revision_id") ON DELETE RESTRICT, CONSTRAINT "outer_task_folder_bindings_base_version_id_outer_space_folder_versions_version_id_fk" FOREIGN KEY ("base_version_id") REFERENCES "outer_space_folder_versions" ("version_id") ON DELETE RESTRICT, CONSTRAINT "outer_task_folder_binding_registration_fk" FOREIGN KEY ("registration_id", "registration_destination_space_id", "registration_revision") REFERENCES "outer_space_registration_revisions" ("registration_id", "destination_space_id", "revision") ON DELETE RESTRICT, CONSTRAINT "outer_task_folder_bindings_kind_check" CHECK ("outer_task_folder_bindings"."kind" = 'workspace'), CONSTRAINT "outer_task_folder_bindings_status_check" CHECK ("outer_task_folder_bindings"."status" IN ('active', 'released', 'revoked', 'refused')), CONSTRAINT "outer_task_folder_bindings_registration_revision_check" CHECK ("outer_task_folder_bindings"."registration_revision" >= 1), CONSTRAINT "outer_task_folder_bindings_registration_fingerprint_check" CHECK (length("outer_task_folder_bindings"."registration_fingerprint") = 71 AND substr("outer_task_folder_bindings"."registration_fingerprint", 1, 7) = 'sha256:' AND substr("outer_task_folder_bindings"."registration_fingerprint", 8) NOT GLOB '*[^0-9a-f]*'), CONSTRAINT "outer_task_folder_bindings_shape_check" CHECK ("outer_task_folder_bindings"."kind" = 'workspace' AND "outer_task_folder_bindings"."access" IN ('read_only', 'read_write') AND "outer_task_folder_bindings"."base_version_id" IS NOT NULL AND "outer_task_folder_bindings"."folder_generation" IS NULL));
--> statement-breakpoint
CREATE TABLE "outer_task_folder_execution_contexts" ("receipt_id" text PRIMARY KEY NOT NULL, "task_id" text NOT NULL, "attempt_id" text NOT NULL, "context_json" text NOT NULL, "recorded_at" text NOT NULL, CONSTRAINT "outer_task_folder_execution_contexts_task_id_outer_tasks_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "outer_tasks" ("task_id") ON DELETE CASCADE);
--> statement-breakpoint
CREATE TABLE "outer_task_places" ("place_id" text PRIMARY KEY NOT NULL, "task_id" text NOT NULL, "generation" integer NOT NULL, "fence" integer NOT NULL, "workspace_isolation_owner" text NOT NULL, "provider_id" text NOT NULL, "profile_id" text NOT NULL, "state" text NOT NULL, "binding_fingerprint" text NOT NULL, "active_attempt_id" text, "recovery_handle_json" text, "record_json" text NOT NULL, "updated_at" text NOT NULL, CONSTRAINT "outer_task_places_state_check" CHECK ("outer_task_places"."state" IN ('allocating', 'ready', 'active', 'recovery_pending', 'releasing', 'released')), CONSTRAINT "outer_task_places_owner_check" CHECK ("outer_task_places"."workspace_isolation_owner" IN ('place_owned', 'folder_owned')));
--> statement-breakpoint
CREATE TABLE "outer_task_private_state_retirements" ("task_id" text PRIMARY KEY NOT NULL, "recorded_at" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_task_provider_storage_kv" ("provider_id" text NOT NULL, "plugin_id" text NOT NULL, "service_id" text NOT NULL, "person_id" text NOT NULL, "profile_id" text NOT NULL DEFAULT '', "space_id" text NOT NULL, "task_id" text NOT NULL, "scope" text NOT NULL, "namespace" text NOT NULL, "authority_scope" text NOT NULL, "key" text NOT NULL, "value_json" text NOT NULL, "updated_at" text NOT NULL, CONSTRAINT "outer_task_provider_storage_kv_provider_id_plugin_id_service_id_person_id_profile_id_space_id_task_id_scope_namespace_authority_scope_key_pk" PRIMARY KEY ("provider_id", "plugin_id", "service_id", "person_id", "profile_id", "space_id", "task_id", "scope", "namespace", "authority_scope", "key"));
--> statement-breakpoint
CREATE TABLE "outer_task_raises" ("raise_id" text PRIMARY KEY NOT NULL, "kind" text NOT NULL, "origin" text NOT NULL, "raiser_task_id" text NOT NULL, "raiser_attempt_id" text, "raiser_person_id" text NOT NULL, "space_id" text NOT NULL, "failed_attempt_id" text, "addressee_person_id" text, "summary" text NOT NULL, "detail" text, "count" integer NOT NULL, "first_at" text NOT NULL, "last_at" text NOT NULL, "state" text NOT NULL, "closed_reason" text, "route_json" text NOT NULL, "request_task_id" text, "card_open" integer NOT NULL, "expires_at" text, CONSTRAINT "outer_task_raises_raiser_task_id_outer_tasks_task_id_fk" FOREIGN KEY ("raiser_task_id") REFERENCES "outer_tasks" ("task_id") ON UPDATE CASCADE ON DELETE CASCADE, CONSTRAINT "outer_task_raises_state_check" CHECK ("outer_task_raises"."state" IN ('open', 'with_person', 'handled', 'closed')), CONSTRAINT "outer_task_raises_kind_check" CHECK ("outer_task_raises"."kind" IN ('approval', 'question', 'problem')));
--> statement-breakpoint
CREATE TABLE "outer_task_resource_ledger" ("entry_id" text PRIMARY KEY NOT NULL, "debit_id" text NOT NULL UNIQUE, "task_id" text NOT NULL, "dimension" text NOT NULL, "authority_key" text NOT NULL, "resource_root_key" text NOT NULL, "meter" text NOT NULL, "operation" text NOT NULL, "amount" integer NOT NULL, "limit" integer, "used_after" integer NOT NULL, "subject_json" text NOT NULL, "reservation_ref" text, "record_json" text NOT NULL, "created_at" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_task_resource_totals" ("task_id" text NOT NULL, "authority_key" text NOT NULL, "used" integer NOT NULL, "updated_at" text NOT NULL, CONSTRAINT "outer_task_resource_totals_task_id_authority_key_pk" PRIMARY KEY ("task_id", "authority_key"));
--> statement-breakpoint
CREATE TABLE "outer_task_returns" ("task_id" text NOT NULL, "source_task_id" text NOT NULL, "source_entry_id" text NOT NULL, "entry_id" text NOT NULL, "admitted_at" text NOT NULL, "value_json" text NOT NULL, "sequence" integer NOT NULL, CONSTRAINT "outer_task_returns_task_id_source_task_id_source_entry_id_pk" PRIMARY KEY ("task_id", "source_task_id", "source_entry_id"));
--> statement-breakpoint
CREATE TABLE "outer_task_trigger_sources" ("task_id" text NOT NULL, "trigger_key" text NOT NULL, "source_kind" text NOT NULL, "source_ref" text NOT NULL, "space_id" text NOT NULL, CONSTRAINT "outer_task_trigger_sources_task_id_trigger_key_pk" PRIMARY KEY ("task_id", "trigger_key"), CONSTRAINT "outer_task_trigger_sources_task_id_outer_tasks_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "outer_tasks" ("task_id") ON UPDATE CASCADE ON DELETE CASCADE);
--> statement-breakpoint
CREATE TABLE "outer_task_webhook_subscriptions" ("id" text PRIMARY KEY NOT NULL, "task_id" text NOT NULL, "trigger_key" text NOT NULL, "space_id" text NOT NULL, "person_id" text NOT NULL, "source_json" text NOT NULL, "endpoint_id" text NOT NULL, "public_url" text, "status" text NOT NULL, "message" text, "last_received_at" text);
--> statement-breakpoint
CREATE TABLE "outer_tasks" ("task_id" text PRIMARY KEY NOT NULL, "space_id" text NOT NULL, "root_id" text NOT NULL, "parent_id" text, "person_id" text NOT NULL, "author" text, "title" text, "status" text NOT NULL, "result_ref" text, "result_recorded_at" text, "result_outcome" text, "awaiting_application" integer NOT NULL, "goal_revision_id" text NOT NULL, "goal_revision" integer NOT NULL, "standing" integer NOT NULL, "detached" integer NOT NULL, "declared_key" text, "declared_member" text, "definition_json" text NOT NULL, "settlement_json" text, "revision_json" text, "current_output_id" text, "withheld_revision_sequence" integer, "depends_on_json" text NOT NULL, "initiating_refs_json" text NOT NULL, "fork_turns_json" text, "resources_json" text NOT NULL, "folder_bindings_json" text NOT NULL, "read_restriction_json" text NOT NULL DEFAULT '[]', "due_at" text, "created_at" text NOT NULL, "updated_at" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_tool_program_executions" ("execution_id" text PRIMARY KEY NOT NULL, "task_id" text NOT NULL, "attempt_id" text NOT NULL, "controller_tool_call_id" text NOT NULL, "surface_id" text NOT NULL, "status" text NOT NULL, "runtime_abi" text NOT NULL, "manifest_fingerprint" text NOT NULL, "active_time_ms" integer NOT NULL DEFAULT 0, "active_started_at" text, "pause_id" text, "pause_lease_expires_at" text, "paused_child_tool_call_id" text, "paused_tool_path" text, "paused_action_digest" text, "owner_address" text NOT NULL, "runtime_lease_id" text, "runtime_lease_epoch" integer, "runtime_lease_acquired_at" text, "runtime_lease_renewed_at" text, "runtime_lease_expires_at" text, "public_trace_ref" text, "reconciliation_reason" text, "limits_json" text NOT NULL, "started_at" text NOT NULL, "updated_at" text NOT NULL, "terminal_at" text, "retention_expires_at" text, CONSTRAINT "outer_tool_program_executions_status_check" CHECK ("outer_tool_program_executions"."status" IN ('pending', 'running', 'paused', 'completed', 'failed', 'terminated', 'lost', 'expired')), CONSTRAINT "outer_tool_program_executions_active_time_check" CHECK ("outer_tool_program_executions"."active_time_ms" >= 0), CONSTRAINT "outer_tool_program_executions_runtime_lease_check" CHECK ((
        "outer_tool_program_executions"."runtime_lease_id" IS NULL
        AND "outer_tool_program_executions"."runtime_lease_epoch" IS NULL
        AND "outer_tool_program_executions"."runtime_lease_acquired_at" IS NULL
        AND "outer_tool_program_executions"."runtime_lease_renewed_at" IS NULL
        AND "outer_tool_program_executions"."runtime_lease_expires_at" IS NULL
      ) OR (
        "outer_tool_program_executions"."runtime_lease_id" IS NOT NULL
        AND "outer_tool_program_executions"."runtime_lease_epoch" >= 1
        AND "outer_tool_program_executions"."runtime_lease_acquired_at" IS NOT NULL
        AND "outer_tool_program_executions"."runtime_lease_renewed_at" IS NOT NULL
        AND "outer_tool_program_executions"."runtime_lease_expires_at" IS NOT NULL
      )), CONSTRAINT "outer_tool_program_executions_pause_check" CHECK ((
        "outer_tool_program_executions"."status" = 'paused'
        AND "outer_tool_program_executions"."pause_id" IS NOT NULL
        AND "outer_tool_program_executions"."pause_lease_expires_at" IS NOT NULL
        AND "outer_tool_program_executions"."paused_child_tool_call_id" IS NOT NULL
        AND "outer_tool_program_executions"."paused_tool_path" IS NOT NULL
        AND "outer_tool_program_executions"."paused_action_digest" IS NOT NULL
        AND "outer_tool_program_executions"."active_started_at" IS NULL
      ) OR (
        "outer_tool_program_executions"."status" <> 'paused'
        AND "outer_tool_program_executions"."pause_id" IS NULL
        AND "outer_tool_program_executions"."pause_lease_expires_at" IS NULL
        AND "outer_tool_program_executions"."paused_child_tool_call_id" IS NULL
        AND "outer_tool_program_executions"."paused_tool_path" IS NULL
        AND "outer_tool_program_executions"."paused_action_digest" IS NULL
      )), CONSTRAINT "outer_tool_program_executions_terminal_check" CHECK ((
        "outer_tool_program_executions"."status" IN ('completed', 'failed', 'terminated', 'lost', 'expired')
        AND "outer_tool_program_executions"."terminal_at" IS NOT NULL
        AND "outer_tool_program_executions"."active_started_at" IS NULL
      ) OR (
        "outer_tool_program_executions"."status" NOT IN ('completed', 'failed', 'terminated', 'lost', 'expired')
        AND "outer_tool_program_executions"."terminal_at" IS NULL
      )));
--> statement-breakpoint
CREATE TABLE "outer_tool_program_public_trace_intents" ("event_id" text PRIMARY KEY NOT NULL, "execution_id" text NOT NULL, "public_trace_ref" text NOT NULL, "frame_digest" text NOT NULL, "frame_json" text NOT NULL, "delivery_state" text NOT NULL, "admitted_at" text NOT NULL, "applied_at" text, CONSTRAINT "outer_tool_program_public_trace_intents_delivery_check" CHECK ("outer_tool_program_public_trace_intents"."delivery_state" IN ('pending', 'applied')), CONSTRAINT "outer_tool_program_public_trace_intents_applied_check" CHECK (("outer_tool_program_public_trace_intents"."delivery_state" = 'pending' AND "outer_tool_program_public_trace_intents"."applied_at" IS NULL) OR ("outer_tool_program_public_trace_intents"."delivery_state" = 'applied' AND "outer_tool_program_public_trace_intents"."applied_at" IS NOT NULL)), CONSTRAINT "outer_tool_program_public_trace_intents_json_check" CHECK (json_valid("outer_tool_program_public_trace_intents"."frame_json") AND json_extract("outer_tool_program_public_trace_intents"."frame_json", '$.schemaVersion') = 'tool-program-runner-lifecycle.v1' AND json_extract("outer_tool_program_public_trace_intents"."frame_json", '$.eventId') = "outer_tool_program_public_trace_intents"."event_id" AND json_extract("outer_tool_program_public_trace_intents"."frame_json", '$.executionId') = "outer_tool_program_public_trace_intents"."execution_id" AND json_extract("outer_tool_program_public_trace_intents"."frame_json", '$.publicTraceRef') = "outer_tool_program_public_trace_intents"."public_trace_ref"));
--> statement-breakpoint
CREATE TABLE "outer_user_access_tokens" ("id" text PRIMARY KEY NOT NULL, "user_id" text NOT NULL, "name" text NOT NULL, "token_hash" text NOT NULL, "runtime_instance_id" text, "status" text NOT NULL, "expires_at" text, "created_at" text NOT NULL, "updated_at" text NOT NULL, "last_used_at" text, "revoked_at" text);
--> statement-breakpoint
CREATE TABLE "outer_user_budget_ledger" ("entry_id" text PRIMARY KEY NOT NULL, "person_id" text NOT NULL, "task_id" text NOT NULL, "attempt_id" text, "meter" text NOT NULL, "operation" text NOT NULL, "amount" integer NOT NULL, "attempted_amount" integer NOT NULL, "limit" integer NOT NULL, "subject_json" text NOT NULL, "record_json" text NOT NULL, "source" text, "created_at" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_user_passwords" ("user_id" text PRIMARY KEY NOT NULL, "password" text NOT NULL, "updated_at" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_user_runtime_channel_outbound_acks" ("key" text PRIMARY KEY NOT NULL, "person_id" text NOT NULL, "connection_id" text NOT NULL, "outbound_id" text NOT NULL, "acked_at" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_user_runtime_channels_v2" ("key" text PRIMARY KEY NOT NULL, "person_id" text NOT NULL, "id" text NOT NULL, "connection_id" text NOT NULL, "app_id" text, "display_name" text, "jid_prefixes_json" text NOT NULL, "capabilities_json" text NOT NULL, "created_at" text NOT NULL, "updated_at" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_user_runtime_lifecycle" ("person_id" text PRIMARY KEY NOT NULL, "runtime_instance_id" text, "ready" integer NOT NULL, "lifecycle_state" text NOT NULL, "started_at" text, "stopped_at" text, "heartbeat_at" text, "updated_at" text NOT NULL, "refresh_reason" text, "stop_reason" text, "socket_connection_id" text, "socket_client_kind" text, "socket_connected_at" text, "socket_disconnected_at" text, "restart_count" integer NOT NULL, "restart_after_at" text, "crash_timestamps_json" text NOT NULL, "last_error" text);
--> statement-breakpoint
CREATE TABLE "outer_user_setup_state" ("person_id" text PRIMARY KEY NOT NULL, "status" text NOT NULL, "flow_version" integer, "completed_at" text, "skipped_at" text, "updated_at" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_user_spaces" ("id" text PRIMARY KEY NOT NULL, "owner_principal_kind" text NOT NULL, "owner_principal_id" text NOT NULL, "slug" text NOT NULL, "display_name" text NOT NULL, "description" text, "workspace_mode" text NOT NULL, "working_directory" text, "provenance_json" text, "owner_app_connection_id" text, "owner_app_id" text, "created_at" text NOT NULL, "updated_at" text NOT NULL, CONSTRAINT "outer_user_spaces_owner_kind_check" CHECK ("outer_user_spaces"."owner_principal_kind" IN ('context_identity', 'collective')), CONSTRAINT "outer_user_spaces_owner_id_check" CHECK (length(trim("outer_user_spaces"."owner_principal_id")) > 0 AND "outer_user_spaces"."owner_principal_id" <> '__global__'), CONSTRAINT "outer_user_spaces_slug_check" CHECK (length(trim("outer_user_spaces"."slug")) > 0));
--> statement-breakpoint
CREATE TABLE "outer_users" ("id" text PRIMARY KEY NOT NULL, "role" text NOT NULL, "status" text NOT NULL, "created_at" text NOT NULL, "updated_at" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_verified_fleet_rosters" ("context_identity_id" text PRIMARY KEY NOT NULL, "schema_version" text NOT NULL, "roster_revision" integer NOT NULL, "payload_digest" text NOT NULL, "revocation_revision" integer NOT NULL, "membership_frontier_id" text NOT NULL, "membership_admitted_set_digest" text NOT NULL, "frontier_source_computer_id" text NOT NULL, "source_fingerprint" text, "roster_json" text NOT NULL, "verified_at" text NOT NULL, "expires_at" text NOT NULL, "retain_until" text NOT NULL, CONSTRAINT "outer_verified_fleet_rosters_context_fk" FOREIGN KEY ("context_identity_id") REFERENCES "outer_context_identities" ("context_identity_id") ON DELETE RESTRICT, CONSTRAINT "outer_verified_fleet_rosters_schema_check" CHECK ("outer_verified_fleet_rosters"."schema_version" = 'verified-fleet-roster-cache.v2'), CONSTRAINT "outer_verified_fleet_rosters_revision_check" CHECK ("outer_verified_fleet_rosters"."roster_revision" >= 1 AND "outer_verified_fleet_rosters"."revocation_revision" >= 0), CONSTRAINT "outer_verified_fleet_rosters_digest_check" CHECK (length("outer_verified_fleet_rosters"."payload_digest") = 71 AND substr("outer_verified_fleet_rosters"."payload_digest", 1, 7) = 'sha256:' AND substr("outer_verified_fleet_rosters"."payload_digest", 8) NOT GLOB '*[^0-9a-f]*'), CONSTRAINT "outer_verified_fleet_rosters_frontier_digest_check" CHECK (length("outer_verified_fleet_rosters"."membership_frontier_id") = 71 AND substr("outer_verified_fleet_rosters"."membership_frontier_id", 1, 7) = 'sha256:' AND substr("outer_verified_fleet_rosters"."membership_frontier_id", 8) NOT GLOB '*[^0-9a-f]*' AND length("outer_verified_fleet_rosters"."membership_admitted_set_digest") = 71 AND substr("outer_verified_fleet_rosters"."membership_admitted_set_digest", 1, 7) = 'sha256:' AND substr("outer_verified_fleet_rosters"."membership_admitted_set_digest", 8) NOT GLOB '*[^0-9a-f]*'), CONSTRAINT "outer_verified_fleet_rosters_lifetime_check" CHECK ("outer_verified_fleet_rosters"."retain_until" >= "outer_verified_fleet_rosters"."expires_at"));
--> statement-breakpoint
CREATE TABLE "outer_vm_setup_artifact_resolutions" ("resolution_key" text PRIMARY KEY NOT NULL, "artifact_json" text NOT NULL, "resolved_at" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_webhook_delivery_failures" ("id" text PRIMARY KEY NOT NULL, "endpoint_id" text NOT NULL, "person_id" text NOT NULL, "reason" text NOT NULL, "occurred_at" text NOT NULL, "source_address" text, "source_headers_json" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_webhook_endpoints" ("id" text PRIMARY KEY NOT NULL, "person_id" text NOT NULL, "tenant_id" text, "display_name" text NOT NULL, "space_id" text, "event_type" text NOT NULL, "provider_kind" text NOT NULL, "secret_hash" text NOT NULL, "signing_secret" text, "enabled" text NOT NULL, "created_at" text NOT NULL, "updated_at" text NOT NULL, "rotated_at" text, "last_triggered_at" text);
--> statement-breakpoint
CREATE TABLE "outer_webhook_probe_alerts" ("id" text PRIMARY KEY NOT NULL, "endpoint_id" text NOT NULL, "person_id" text NOT NULL, "reason" text NOT NULL, "triggered_at" text NOT NULL, "count_at_trigger" integer NOT NULL, "source_addresses_json" text NOT NULL);
--> statement-breakpoint
CREATE TABLE "outer_workspace_access_grants" ("id" text PRIMARY KEY NOT NULL, "person_id" text NOT NULL, "space_id" text NOT NULL, "site_ref_json" text, "thread_id" text, "run_id" text, "scope" text NOT NULL, "root_role" text NOT NULL, "source_kind" text NOT NULL, "source_id" text, "producer_kind" text, "producer_id" text, "host_path" text NOT NULL, "canonical_host_path" text NOT NULL, "target_path" text, "access_mode" text NOT NULL, "permission_pattern" text, "restart_required" integer NOT NULL, "status" text NOT NULL, "created_at" text NOT NULL, "updated_at" text NOT NULL, "expires_at" text, "revoked_at" text, "metadata_json" text);
--> statement-breakpoint
CREATE INDEX "idx_outer_account_invites_code" ON "outer_account_invites" ("code_hash");
--> statement-breakpoint
CREATE INDEX "idx_outer_account_invites_status" ON "outer_account_invites" ("status", "expires_at");
--> statement-breakpoint
CREATE INDEX "idx_outer_computer_pair_requests_requester" ON "outer_computer_pair_requests" ("requester_computer_id");
--> statement-breakpoint
CREATE INDEX "idx_outer_device_pairings_code" ON "outer_device_pairings" ("code_hash");
--> statement-breakpoint
CREATE INDEX "idx_outer_device_pairings_person" ON "outer_device_pairings" ("person_id", "kind", "status");
--> statement-breakpoint
CREATE INDEX "idx_outer_paired_computers_user_peer" ON "outer_paired_computers" ("person_id", "peer_computer_id");
--> statement-breakpoint
CREATE INDEX "idx_outer_plugin_account_removals_person" ON "outer_plugin_account_removals" ("person_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "idx_outer_plugin_accounts_default" ON "outer_plugin_accounts" ("person_id", "plugin_id") WHERE "outer_plugin_accounts"."is_default" = 1;
--> statement-breakpoint
CREATE INDEX "idx_outer_plugin_accounts_person" ON "outer_plugin_accounts" ("person_id", "plugin_id");
--> statement-breakpoint
CREATE INDEX "idx_outer_plugin_accounts_provider" ON "outer_plugin_accounts" ("person_id", "provider_id");
--> statement-breakpoint
CREATE INDEX "idx_outer_resource_debits_user_created" ON "outer_resource_debits" ("person_id", "created_at");
--> statement-breakpoint
CREATE INDEX "idx_outer_resource_debits_user_root" ON "outer_resource_debits" ("person_id", "root_id");
--> statement-breakpoint
CREATE INDEX "idx_outer_resource_debits_user_space" ON "outer_resource_debits" ("person_id", "space_id");
--> statement-breakpoint
CREATE INDEX "idx_outer_resource_debits_user_task" ON "outer_resource_debits" ("person_id", "task_id");
--> statement-breakpoint
CREATE INDEX "idx_outer_resource_pricing_rates_effective" ON "outer_resource_pricing_rates" ("amount_dimension", "effective_from", "effective_until");
--> statement-breakpoint
CREATE INDEX "idx_outer_resource_pricing_rates_lookup" ON "outer_resource_pricing_rates" ("provider_id", "model_id", "amount_dimension", "effective_from");
--> statement-breakpoint
CREATE UNIQUE INDEX "idx_outer_rt_hash" ON "outer_runtime_auth_tokens" ("token_hash");
--> statement-breakpoint
CREATE INDEX "idx_outer_rt_leased_by" ON "outer_runtime_auth_tokens" ("leased_by_token_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "idx_outer_uat_hash" ON "outer_user_access_tokens" ("token_hash");
--> statement-breakpoint
CREATE INDEX "idx_outer_user_budget_ledger_person_meter_created" ON "outer_user_budget_ledger" ("person_id", "meter", "created_at", "amount");
--> statement-breakpoint
CREATE INDEX "outer_account_folder_preparations_state_idx" ON "outer_account_folder_preparations" ("state");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_admission_receipt_boundary_refs_identity_uidx" ON "outer_admission_receipt_boundary_refs" ("receipt_id", "family", "boundary_ref");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_admission_receipts_idempotency_uidx" ON "outer_admission_receipts" ("idempotency_key");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_admission_receipts_ingress_uidx" ON "outer_admission_receipts" ("ingress_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_admit_submission_commands_scope_idempotency_uidx" ON "outer_admit_submission_commands" ("scope_key", "idempotency_key");
--> statement-breakpoint
CREATE INDEX "outer_admit_submission_commands_task_idx" ON "outer_admit_submission_commands" ("root_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_authoring_address_evidence_refs_identity_uidx" ON "outer_authoring_address_evidence_refs" ("authoring_address_id", "evidence_kind", "task_id", "evidence_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_authoring_addresses_bound_ref_uidx" ON "outer_authoring_addresses" ("authoring_address_id", "root_id", "task_id");
--> statement-breakpoint
CREATE INDEX "outer_authoring_addresses_task_idx" ON "outer_authoring_addresses" ("task_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_authoring_addresses_task_ref_uidx" ON "outer_authoring_addresses" ("authoring_address_id", "task_id");
--> statement-breakpoint
CREATE INDEX "outer_collective_invites_collective_idx" ON "outer_collective_invites" ("collective_context_id");
--> statement-breakpoint
CREATE INDEX "outer_collective_invites_invitee_idx" ON "outer_collective_invites" ("invitee_context_identity_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_collective_memberships_joined_member_uidx" ON "outer_collective_memberships" ("collective_context_id", "member_context_identity_id") WHERE "outer_collective_memberships"."status" = 'joined';
--> statement-breakpoint
CREATE INDEX "outer_collective_memberships_member_idx" ON "outer_collective_memberships" ("member_context_identity_id", "status");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_collective_memberships_membership_collective_uidx" ON "outer_collective_memberships" ("membership_id", "collective_context_id");
--> statement-breakpoint
CREATE INDEX "outer_command_outbox_due" ON "outer_command_outbox" ("next_attempt_at", "command_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_content_mention_changes_holder_uidx" ON "outer_content_mention_changes" ("source", "holder");
--> statement-breakpoint
CREATE INDEX "outer_content_mentions_holder_idx" ON "outer_content_mentions" ("source", "holder");
--> statement-breakpoint
CREATE INDEX "outer_execution_attempts_computer_live_idx" ON "outer_execution_attempts" ("computer_id") WHERE "outer_execution_attempts"."outcome" IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_execution_attempts_live_uidx" ON "outer_execution_attempts" ("task_id") WHERE "outer_execution_attempts"."outcome" IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_execution_attempts_task_number_uidx" ON "outer_execution_attempts" ("task_id", "number");
--> statement-breakpoint
CREATE INDEX "outer_execution_dependencies_source_idx" ON "outer_execution_dependencies" ("source_task_id");
--> statement-breakpoint
CREATE INDEX "outer_execution_egress_decisions_attempt_time_idx" ON "outer_execution_egress_decisions" ("attempt_id", "decided_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_execution_egress_decisions_attempt_unique" ON "outer_execution_egress_decisions" ("egress_attempt_id");
--> statement-breakpoint
CREATE INDEX "outer_execution_egress_receipts_attempt_time_idx" ON "outer_execution_egress_receipts" ("attempt_id", "completed_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_execution_egress_receipts_attempt_unique" ON "outer_execution_egress_receipts" ("egress_attempt_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_execution_egress_receipts_decision_unique" ON "outer_execution_egress_receipts" ("decision_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_execution_folder_uses_live_attempt_uidx" ON "outer_execution_folder_uses" ("task_id", "folder_id", "attempt_id") WHERE "outer_execution_folder_uses"."retired_at" IS NULL AND "outer_execution_folder_uses"."attempt_id" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_execution_folder_uses_live_task_uidx" ON "outer_execution_folder_uses" ("task_id", "folder_id") WHERE "outer_execution_folder_uses"."retired_at" IS NULL AND "outer_execution_folder_uses"."attempt_id" IS NULL;
--> statement-breakpoint
CREATE INDEX "outer_execution_folder_uses_retired_idx" ON "outer_execution_folder_uses" ("computer_id") WHERE "outer_execution_folder_uses"."retired_at" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_execution_grants_attempt_uidx" ON "outer_execution_grants" ("attempt_id");
--> statement-breakpoint
CREATE INDEX "outer_execution_inputs_attempt_idx" ON "outer_execution_inputs" ("attempt_id");
--> statement-breakpoint
CREATE INDEX "outer_execution_inputs_unread_idx" ON "outer_execution_inputs" ("task_id", "state", "accept_order");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_execution_instances_live_uidx" ON "outer_execution_instances" ("live_attempt_id") WHERE "outer_execution_instances"."live_attempt_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "outer_execution_surface_offer_fences_target_expiry_idx" ON "outer_execution_surface_offer_fences" ("target_computer_id", "expires_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_execution_surface_offer_fences_target_offer_uidx" ON "outer_execution_surface_offer_fences" ("target_computer_id", "offer_id");
--> statement-breakpoint
CREATE INDEX "outer_execution_surface_offer_fences_target_place_expiry_idx" ON "outer_execution_surface_offer_fences" ("target_computer_id", json_extract("offer_json", '$.profile.place.placeId'), "expires_at");
--> statement-breakpoint
CREATE INDEX "outer_execution_surface_offer_lifecycles_status_expiry_idx" ON "outer_execution_surface_offer_lifecycles" ("status", "observation_expires_at", "presence_expires_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_execution_surface_offer_lifecycles_target_offer_uidx" ON "outer_execution_surface_offer_lifecycles" ("target_computer_id", "offer_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_execution_surface_reservations_idempotency_uidx" ON "outer_execution_surface_reservations" ("idempotency_key");
--> statement-breakpoint
CREATE INDEX "outer_execution_surface_reservations_offer_state_expiry_idx" ON "outer_execution_surface_reservations" ("offer_id", "status", "expires_at");
--> statement-breakpoint
CREATE INDEX "outer_execution_surface_reservations_operation_idx" ON "outer_execution_surface_reservations" ("operation_hash", "attempt_id", "status");
--> statement-breakpoint
CREATE INDEX "outer_execution_turn_end_requests_task_idx" ON "outer_execution_turn_end_requests" ("task_id");
--> statement-breakpoint
CREATE INDEX "outer_fleet_certified_computer_author_projection_exact_idx" ON "outer_fleet_certified_computer_author_projections" ("context_identity_id", "computer_id", "law_frontier_digest");
--> statement-breakpoint
CREATE INDEX "outer_fleet_certified_computer_author_projection_generation_idx" ON "outer_fleet_certified_computer_author_projections" ("context_identity_id", "computer_id", "generation");
--> statement-breakpoint
CREATE INDEX "outer_fleet_certified_computer_author_transition_exact_idx" ON "outer_fleet_certified_computer_author_transitions" ("context_identity_id", "computer_id", "law_frontier_digest");
--> statement-breakpoint
CREATE INDEX "outer_fleet_device_pairings_connection_idx" ON "outer_fleet_device_pairings" ("connection_id");
--> statement-breakpoint
CREATE INDEX "outer_fleet_device_pairings_device_idx" ON "outer_fleet_device_pairings" ("context_identity_id", "app_id", "device_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_fleet_device_pairings_grant_generation_unique" ON "outer_fleet_device_pairings" ("context_identity_id", "app_id", "device_id", "grant_generation");
--> statement-breakpoint
CREATE INDEX "outer_fleet_device_proof_expiry_idx" ON "outer_fleet_device_proof_nonces" ("expires_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_fleet_device_proof_identity_unique" ON "outer_fleet_device_proof_nonces" ("context_identity_id", "device_id", "device_key_id", "proof_id");
--> statement-breakpoint
CREATE INDEX "outer_fleet_fact_author_sequences_computer_stream_idx" ON "outer_fleet_fact_author_sequences" ("context_identity_id", "author_computer_id", "stream_id");
--> statement-breakpoint
CREATE INDEX "outer_fleet_fact_equivocations_stream_idx" ON "outer_fleet_fact_equivocations" ("context_identity_id", "author_principal_id", "author_computer_id", "stream_id");
--> statement-breakpoint
CREATE INDEX "outer_fleet_fact_frontier_members_fact_idx" ON "outer_fleet_fact_frontier_members" ("fact_id", "frontier_id");
--> statement-breakpoint
CREATE INDEX "outer_fleet_fact_frontiers_law_idx" ON "outer_fleet_fact_frontiers" ("law_frontier_digest");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_fleet_fact_streams_author_stream_uidx" ON "outer_fleet_fact_streams" ("context_identity_id", "author_principal_id", "author_computer_id", "stream_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_fleet_facts_author_stream_sequence_uidx" ON "outer_fleet_facts" ("context_identity_id", "author_principal_id", "author_computer_id", "stream_id", "stream_sequence");
--> statement-breakpoint
CREATE INDEX "outer_fleet_facts_command_idx" ON "outer_fleet_facts" ("command_id", "scope_kind", "scope_identity_id", "record_ref");
--> statement-breakpoint
CREATE INDEX "outer_fleet_facts_conversation_projection_idx" ON "outer_fleet_facts" ("scope_kind", "scope_identity_id", "record_ref", "record_schema_version", json_extract("envelope_json", '$.payload.payload.kind'), json_extract("envelope_json", '$.payload.payload.value.value.attemptId'), json_extract("envelope_json", '$.payload.payload.value.value.toolCallId'), json_extract("envelope_json", '$.payload.payload.value.value.toolName'), json_extract("envelope_json", '$.payload.payload.value.value.phase'), json_extract("envelope_json", '$.payload.payload.value.value.taskId')) WHERE "outer_fleet_facts"."record_family" = 'conversation';
--> statement-breakpoint
CREATE INDEX "outer_fleet_facts_family_subject_idx" ON "outer_fleet_facts" ("scope_kind", "scope_identity_id", "record_family", "record_ref");
--> statement-breakpoint
CREATE INDEX "outer_fleet_facts_law_frontier_idx" ON "outer_fleet_facts" ("context_identity_id", "law_frontier_digest");
--> statement-breakpoint
CREATE INDEX "outer_fleet_facts_record_idx" ON "outer_fleet_facts" ("scope_kind", "scope_identity_id", "record_family", "record_schema_version", "record_ref");
--> statement-breakpoint
CREATE INDEX "outer_fleet_facts_seat_lineage_idx" ON "outer_fleet_facts" ("scope_kind", "scope_identity_id", "record_ref", "seat_recovery_generation", "seat_epoch");
--> statement-breakpoint
CREATE INDEX "outer_fleet_facts_subject_idx" ON "outer_fleet_facts" ("scope_kind", "scope_identity_id", "record_ref");
--> statement-breakpoint
CREATE INDEX "outer_fleet_facts_task_idx" ON "outer_fleet_facts" ("root_id", "record_schema_version", "record_ref");
--> statement-breakpoint
CREATE INDEX "outer_fleet_facts_value_ref_idx" ON "outer_fleet_facts" ("scope_kind", "scope_identity_id", "record_ref", "value_ref") WHERE "outer_fleet_facts"."value_ref" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "outer_fleet_local_sessions_connection_idx" ON "outer_fleet_local_sessions" ("app_connection_id", "status");
--> statement-breakpoint
CREATE INDEX "outer_fleet_local_sessions_expiry_idx" ON "outer_fleet_local_sessions" ("status", "expires_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_fleet_local_sessions_slot_generation_unique" ON "outer_fleet_local_sessions" ("slot_key", "session_generation");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_fleet_local_sessions_token_unique" ON "outer_fleet_local_sessions" ("token_digest");
--> statement-breakpoint
CREATE INDEX "outer_fleet_local_socket_tickets_expiry_idx" ON "outer_fleet_local_socket_tickets" ("expires_at");
--> statement-breakpoint
CREATE INDEX "outer_fleet_local_socket_tickets_session_idx" ON "outer_fleet_local_socket_tickets" ("session_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_folder_commit_items_operation_folder_uidx" ON "outer_folder_commit_operation_items" ("operation_id", "folder_id");
--> statement-breakpoint
CREATE INDEX "outer_folder_commit_items_status_idx" ON "outer_folder_commit_operation_items" ("status", "updated_at");
--> statement-breakpoint
CREATE INDEX "outer_folder_commit_status_idx" ON "outer_folder_commit_operations" ("status", "updated_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_folder_commit_task_idempotency_uidx" ON "outer_folder_commit_operations" ("task_id", "idempotency_key");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_folder_custodies_folder_uidx" ON "outer_folder_custodies" ("folder_id");
--> statement-breakpoint
CREATE INDEX "outer_folder_custodies_provider_idx" ON "outer_folder_custodies" ("provider_id", "status");
--> statement-breakpoint
CREATE INDEX "outer_folder_fetch_grants_folder_status_idx" ON "outer_folder_fetch_grants" ("folder_id", "status", "expires_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_folder_fetch_grants_token_uidx" ON "outer_folder_fetch_grants" ("token_digest");
--> statement-breakpoint
CREATE INDEX "outer_folder_provider_preparations_status_idx" ON "outer_folder_provider_preparations" ("status", "updated_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_folder_writer_leases_active_task_folder_uidx" ON "outer_folder_writer_leases" ("task_id", "folder_id") WHERE "outer_folder_writer_leases"."status" = 'active' AND "outer_folder_writer_leases"."access" = 'read_write';
--> statement-breakpoint
CREATE INDEX "outer_folder_writer_leases_task_idx" ON "outer_folder_writer_leases" ("task_id", "status");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_identity_location_bindings_authoritative_uidx" ON "outer_identity_location_bindings" ("context_identity_id") WHERE "outer_identity_location_bindings"."status" = 'authoritative';
--> statement-breakpoint
CREATE INDEX "outer_identity_location_bindings_identity_generation_idx" ON "outer_identity_location_bindings" ("context_identity_id", "generation");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_identity_location_bindings_identity_generation_uidx" ON "outer_identity_location_bindings" ("context_identity_id", "generation");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_identity_location_bindings_pending_uidx" ON "outer_identity_location_bindings" ("context_identity_id") WHERE "outer_identity_location_bindings"."status" = 'pending';
--> statement-breakpoint
CREATE INDEX "outer_ingress_arrival_received_idx" ON "outer_ingress_arrivals" ("owner_principal_ref", "received_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_ingress_arrival_scoped_identity_uq" ON "outer_ingress_arrivals" ("owner_principal_ref", "source_instance_ref", "binding_scope_ref", "surface_fingerprint", "event", "identity_namespace", "external_event_id", "revision_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_ingress_arrival_source_revision_uq" ON "outer_ingress_arrivals" ("owner_principal_ref", "source_instance_ref", "binding_scope_ref", "surface_fingerprint", "event", "identity_namespace", "external_event_id", "source_revision_fingerprint");
--> statement-breakpoint
CREATE INDEX "outer_ingress_arrival_undelivered_idx" ON "outer_ingress_arrivals" ("delivered_at", "arrival_ordinal");
--> statement-breakpoint
CREATE INDEX "outer_ingress_refusals_arrival_idx" ON "outer_ingress_refusals" ("arrival_id", "recorded_at");
--> statement-breakpoint
CREATE INDEX "outer_ingress_refusals_attempt_idx" ON "outer_ingress_refusals" ("attempt_ref", "recorded_at");
--> statement-breakpoint
CREATE INDEX "outer_ingress_refusals_owner_idx" ON "outer_ingress_refusals" ("owner_principal_ref", "recorded_at");
--> statement-breakpoint
CREATE INDEX "outer_journal_content_subject_idx" ON "outer_journal_content" ("scope_kind", "scope_identity_id", "subject");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_legacy_auth_remediations_source_unique" ON "outer_legacy_auth_remediations" ("source_fingerprint");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_local_auth_context_bindings_active_user_uidx" ON "outer_local_auth_context_bindings" ("local_auth_user_id") WHERE "outer_local_auth_context_bindings"."status" = 'active';
--> statement-breakpoint
CREATE INDEX "outer_local_auth_context_bindings_identity_status_idx" ON "outer_local_auth_context_bindings" ("context_identity_id", "status");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_local_auth_context_bindings_user_generation_uidx" ON "outer_local_auth_context_bindings" ("local_auth_user_id", "generation");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_model_graph_revisions_provider_uidx" ON "outer_model_graph_revisions" ("provider_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_paired_app_uploads_connection_idempotency_uidx" ON "outer_paired_app_uploads" ("connection_id", "idempotency_key");
--> statement-breakpoint
CREATE INDEX "outer_physical_execution_receipts_cell_time_idx" ON "outer_physical_execution_receipts" ("cell_id", "validated_at");
--> statement-breakpoint
CREATE INDEX "outer_physical_execution_receipts_launch_idx" ON "outer_physical_execution_receipts" ("launch_id");
--> statement-breakpoint
CREATE INDEX "outer_provider_storage_kv_list_idx" ON "outer_provider_storage_kv" ("person_id", "plugin_id", "service_id", "scope", "space_id", "namespace", "key");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_remote_transport_credentials_binding_uidx" ON "outer_remote_transport_credentials" ("binding_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_remote_transport_credentials_inbound_hash_uidx" ON "outer_remote_transport_credentials" ("inbound_credential_hash");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_remote_transport_credentials_outbound_ref_uidx" ON "outer_remote_transport_credentials" ("outbound_credential_secret_ref");
--> statement-breakpoint
CREATE INDEX "outer_request_task_projection_attempt_idx" ON "outer_request_task_projection" ("attempt_id");
--> statement-breakpoint
CREATE INDEX "outer_request_task_projection_task_status_idx" ON "outer_request_task_projection" ("task_id", "status");
--> statement-breakpoint
CREATE INDEX "outer_request_task_projection_user_status_created_idx" ON "outer_request_task_projection" ("person_id", "status", "created_at");
--> statement-breakpoint
CREATE INDEX "outer_retention_deletion_receipts_expiry_idx" ON "outer_retention_deletion_receipts" ("expires_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_retention_deletion_receipts_job_uidx" ON "outer_retention_deletion_receipts" ("job_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_retention_jobs_idempotency_uidx" ON "outer_retention_jobs" ("idempotency_key");
--> statement-breakpoint
CREATE INDEX "outer_retention_jobs_resume_idx" ON "outer_retention_jobs" ("status", "next_attempt_at");
--> statement-breakpoint
CREATE INDEX "outer_retention_jobs_space_idx" ON "outer_retention_jobs" ("space_id", "created_at");
--> statement-breakpoint
CREATE INDEX "outer_retention_managed_objects_resume_idx" ON "outer_retention_managed_object_deletions" ("job_id", "participant_id", "status");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_retention_participant_operations_idempotency_uidx" ON "outer_retention_participant_operations" ("idempotency_key");
--> statement-breakpoint
CREATE INDEX "outer_retention_previews_space_expiry_idx" ON "outer_retention_previews" ("space_id", "expires_at");
--> statement-breakpoint
CREATE INDEX "outer_retention_stream_owners_space_idx" ON "outer_retention_stream_owners" ("space_id", "stream_kind");
--> statement-breakpoint
CREATE INDEX "outer_retention_stream_owners_task_idx" ON "outer_retention_stream_owners" ("root_id");
--> statement-breakpoint
CREATE INDEX "outer_root_folder_heads_folder_idx" ON "outer_root_folder_heads" ("folder_id", "version_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_root_folder_scope_root_sequence_uidx" ON "outer_root_folder_scope_revisions" ("root_id", "sequence");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_root_folder_scope_root_source_uidx" ON "outer_root_folder_scope_revisions" ("root_id", "source_key");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_root_graph_revisions_command_uidx" ON "outer_root_responsibility_graph_revisions" ("root_id", "command_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_root_graph_revisions_idempotency_uidx" ON "outer_root_responsibility_graph_revisions" ("root_id", "idempotency_key");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_root_graph_revisions_parent_uidx" ON "outer_root_responsibility_graph_revisions" ("root_id", "expected_prior_head_revision_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_root_graph_revisions_proposal_uidx" ON "outer_root_responsibility_graph_revisions" ("root_id", "proposal_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_root_graph_revisions_receipt_uidx" ON "outer_root_responsibility_graph_revisions" ("receipt_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_root_graph_revisions_sequence_uidx" ON "outer_root_responsibility_graph_revisions" ("root_id", "revision");
--> statement-breakpoint
CREATE INDEX "outer_root_retention_states_terminal_idx" ON "outer_root_retention_states" ("terminal_at");
--> statement-breakpoint
CREATE INDEX "outer_root_viewer_states_viewer_idx" ON "outer_root_viewer_states" ("viewer_principal_id", "updated_at", "root_id");
--> statement-breakpoint
CREATE INDEX "outer_runtime_event_receipts_user_idx" ON "outer_runtime_event_receipts" ("person_id", "recorded_at");
--> statement-breakpoint
CREATE INDEX "outer_runtime_events_user_order_idx" ON "outer_runtime_events" ("person_id", "occurred_at", "sequence");
--> statement-breakpoint
CREATE INDEX "outer_runtime_events_user_topic_idx" ON "outer_runtime_events" ("person_id", "type", "occurred_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_runtime_pack_ambient_witness_fingerprint_unique" ON "outer_runtime_pack_ambient_witnesses" ("selected_computer_id", "witness_fingerprint");
--> statement-breakpoint
CREATE INDEX "outer_runtime_pack_ambient_witness_pack_idx" ON "outer_runtime_pack_ambient_witnesses" ("selected_computer_id", "pack_id", "state");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_runtime_pack_computer_request_idempotency_unique" ON "outer_runtime_pack_computer_requests" ("idempotency_key");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_runtime_pack_convergence_idempotency_unique" ON "outer_runtime_pack_convergence_operations" ("selected_computer_id", "idempotency_key");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_runtime_pack_convergence_scope_revision_unique" ON "outer_runtime_pack_convergence_operations" ("selected_computer_id", "scope_kind", "scope_id", "convergence_revision");
--> statement-breakpoint
CREATE INDEX "outer_runtime_pack_convergence_state_idx" ON "outer_runtime_pack_convergence_operations" ("selected_computer_id", "state", "updated_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_runtime_pack_operation_root_owner_unique" ON "outer_runtime_pack_operation_roots" ("operation_kind", "operation_id");
--> statement-breakpoint
CREATE INDEX "outer_runtime_pack_operation_root_state_idx" ON "outer_runtime_pack_operation_roots" ("selected_computer_id", "state");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_runtime_pack_policy_fingerprint_unique" ON "outer_runtime_pack_policy_revisions" ("policy_fingerprint");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_runtime_pack_policy_scope_revision_unique" ON "outer_runtime_pack_policy_revisions" ("scope_kind", "scope_id", "policy_id", "revision");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_runtime_pack_provision_fingerprint_unique" ON "outer_runtime_pack_provision_revisions" ("provision_fingerprint");
--> statement-breakpoint
CREATE INDEX "outer_runtime_pack_provision_provider_idx" ON "outer_runtime_pack_provision_revisions" ("provider_id", "revoked");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_runtime_pack_provision_revision_unique" ON "outer_runtime_pack_provision_revisions" ("pack_id", "revision");
--> statement-breakpoint
CREATE INDEX "outer_runtime_pack_realization_active_idx" ON "outer_runtime_pack_realizations" ("selected_computer_id", "pack_id", "active", "state");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_runtime_pack_realization_generation_unique" ON "outer_runtime_pack_realizations" ("selected_computer_id", "pack_id", "generation_fingerprint");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_runtime_pack_resolution_member_ordinal_unique" ON "outer_runtime_pack_resolution_members" ("resolution_set_id", "ordinal");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_runtime_pack_resolution_member_pack_unique" ON "outer_runtime_pack_resolution_members" ("resolution_set_id", "pack_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_runtime_pack_resolution_set_fingerprint_unique" ON "outer_runtime_pack_resolution_sets" ("resolution_set_fingerprint");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_runtime_pack_resolution_set_operation_revision_unique" ON "outer_runtime_pack_resolution_sets" ("operation_id", "convergence_revision");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_runtime_pack_revocation_scope_revision_unique" ON "outer_runtime_pack_revocations" ("scope_kind", "scope_ref", "revision");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_runtime_pack_supply_selection_target_unique" ON "outer_runtime_pack_supply_selections" ("selected_computer_id", "pack_id", "target_key");
--> statement-breakpoint
CREATE INDEX "outer_runtime_provider_availability_space_idx" ON "outer_runtime_provider_availability" ("space_id");
--> statement-breakpoint
CREATE INDEX "outer_runtime_refresh_queue_user_created_idx" ON "outer_runtime_refresh_queue" ("person_id", "created_at");
--> statement-breakpoint
CREATE INDEX "outer_runtime_refresh_queue_user_reason_idx" ON "outer_runtime_refresh_queue" ("person_id", "reason");
--> statement-breakpoint
CREATE INDEX "outer_schedule_root_lifts_space_idx" ON "outer_schedule_root_lifts" ("space_id");
--> statement-breakpoint
CREATE INDEX "outer_search_documents_content_idx" ON "outer_search_documents" ("content_digest");
--> statement-breakpoint
CREATE INDEX "outer_search_documents_evidence_idx" ON "outer_search_documents" ("evidence_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_search_documents_id_idx" ON "outer_search_documents" ("document_id");
--> statement-breakpoint
CREATE INDEX "outer_search_documents_subject_idx" ON "outer_search_documents" ("scope_kind", "scope_identity_id", "subject");
--> statement-breakpoint
CREATE INDEX "outer_search_documents_task_idx" ON "outer_search_documents" ("task_id", "at");
--> statement-breakpoint
CREATE INDEX "outer_search_postings_document_idx" ON "outer_search_postings" ("document_key");
--> statement-breakpoint
CREATE INDEX "outer_secret_store_refs_scope_idx" ON "outer_secret_store_refs" ("scope", "ref");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_space_current_membership_principal_uidx" ON "outer_space_current_memberships" ("space_id", "principal_kind", "principal_id");
--> statement-breakpoint
CREATE INDEX "outer_space_current_registration_destination_idx" ON "outer_space_current_registrations" ("destination_space_id", "registration_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_space_folder_credentials_folder_uidx" ON "outer_space_folder_credential_bindings" ("folder_id") WHERE "outer_space_folder_credential_bindings"."status" = 'active';
--> statement-breakpoint
CREATE INDEX "outer_space_folder_receipts_folder_time_idx" ON "outer_space_folder_receipts" ("folder_id", "occurred_at");
--> statement-breakpoint
CREATE INDEX "outer_space_folder_receipts_space_time_idx" ON "outer_space_folder_receipts" ("space_id", "occurred_at");
--> statement-breakpoint
CREATE INDEX "outer_space_folder_receipts_task_time_idx" ON "outer_space_folder_receipts" ("task_id", "occurred_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_space_folder_restrictions_active_subject_uidx" ON "outer_space_folder_restrictions" ("folder_id", "subject_kind", "subject_key") WHERE "outer_space_folder_restrictions"."status" = 'active';
--> statement-breakpoint
CREATE INDEX "outer_space_folder_restrictions_space_idx" ON "outer_space_folder_restrictions" ("space_id", "status");
--> statement-breakpoint
CREATE INDEX "outer_space_folder_versions_folder_created_idx" ON "outer_space_folder_versions" ("folder_id", "created_at");
--> statement-breakpoint
CREATE INDEX "outer_space_folder_versions_folder_parent_idx" ON "outer_space_folder_versions" ("folder_id", "parent_version_id");
--> statement-breakpoint
CREATE INDEX "outer_space_folder_versions_folder_task_idx" ON "outer_space_folder_versions" ("folder_id", "producer_root_id");
--> statement-breakpoint
CREATE INDEX "outer_space_folders_space_handle_idx" ON "outer_space_folders" ("space_id", "mention_handle");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_space_folders_space_role_uidx" ON "outer_space_folders" ("space_id", "role") WHERE "outer_space_folders"."status" = 'active';
--> statement-breakpoint
CREATE INDEX "outer_space_folders_space_status_idx" ON "outer_space_folders" ("space_id", "status", "kind_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_space_membership_pointer_uidx" ON "outer_space_membership_revisions" ("membership_revision_id", "membership_id", "space_id", "revision");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_space_membership_principal_revision_uidx" ON "outer_space_membership_revisions" ("space_id", "principal_kind", "principal_id", "revision");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_space_membership_revision_uidx" ON "outer_space_membership_revisions" ("membership_id", "revision");
--> statement-breakpoint
CREATE INDEX "outer_space_membership_space_status_idx" ON "outer_space_membership_revisions" ("space_id", "status");
--> statement-breakpoint
CREATE INDEX "outer_space_mount_removals_viewer_space_idx" ON "outer_space_mount_removals" ("viewer_principal_id", "space_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_space_mounts_identity_scope_uidx" ON "outer_space_mounts" ("mount_id", "viewer_principal_kind", "viewer_principal_id", "space_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_space_mounts_personal_top_level_uidx" ON "outer_space_mounts" ("viewer_principal_kind", "viewer_principal_id") WHERE "outer_space_mounts"."viewer_principal_kind" = 'context_identity' AND "outer_space_mounts"."parent_mount_id" IS NULL;
--> statement-breakpoint
CREATE INDEX "outer_space_mounts_viewer_parent_order_idx" ON "outer_space_mounts" ("viewer_principal_kind", "viewer_principal_id", "parent_mount_id", "position", "mount_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_space_mounts_viewer_space_uidx" ON "outer_space_mounts" ("viewer_principal_kind", "viewer_principal_id", "space_id");
--> statement-breakpoint
CREATE INDEX "outer_space_registration_destination_status_idx" ON "outer_space_registration_revisions" ("destination_space_id", "status", "family");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_space_registration_folder_binding_uidx" ON "outer_space_registration_revisions" ("registration_id", "destination_space_id", "revision");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_space_registration_pointer_uidx" ON "outer_space_registration_revisions" ("registration_revision_id", "registration_id", "destination_space_id", "revision");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_space_registration_revision_uidx" ON "outer_space_registration_revisions" ("registration_id", "revision");
--> statement-breakpoint
CREATE INDEX "outer_task_cancellation_intents_task_idx" ON "outer_task_cancellation_intents" ("task_id", "requested_at");
--> statement-breakpoint
CREATE INDEX "outer_task_erasures_root_idx" ON "outer_task_erasures" ("root_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_task_folder_adoptions_folder_uidx" ON "outer_task_folder_adoptions" ("folder");
--> statement-breakpoint
CREATE INDEX "outer_task_folder_bindings_folder_status_idx" ON "outer_task_folder_bindings" ("folder_id", "status");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_task_folder_bindings_task_folder_uidx" ON "outer_task_folder_bindings" ("task_id", "folder_id");
--> statement-breakpoint
CREATE INDEX "outer_task_folder_execution_contexts_attempt_idx" ON "outer_task_folder_execution_contexts" ("task_id", "attempt_id");
--> statement-breakpoint
CREATE INDEX "outer_task_folder_execution_contexts_task_time_idx" ON "outer_task_folder_execution_contexts" ("task_id", "recorded_at");
--> statement-breakpoint
CREATE INDEX "outer_task_places_state_time_idx" ON "outer_task_places" ("state", "updated_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_task_places_task_generation_uidx" ON "outer_task_places" ("task_id", "generation");
--> statement-breakpoint
CREATE INDEX "outer_task_places_task_state_idx" ON "outer_task_places" ("task_id", "state");
--> statement-breakpoint
CREATE INDEX "outer_task_private_state_retirements_recorded_idx" ON "outer_task_private_state_retirements" ("recorded_at", "task_id");
--> statement-breakpoint
CREATE INDEX "outer_task_provider_storage_kv_list_idx" ON "outer_task_provider_storage_kv" ("provider_id", "plugin_id", "service_id", "person_id", "profile_id", "space_id", "task_id", "scope", "namespace", "authority_scope", "key");
--> statement-breakpoint
CREATE INDEX "outer_task_raises_card_idx" ON "outer_task_raises" ("card_open", "state");
--> statement-breakpoint
CREATE INDEX "outer_task_raises_raiser_state_idx" ON "outer_task_raises" ("raiser_task_id", "state");
--> statement-breakpoint
CREATE INDEX "outer_task_raises_state_last_idx" ON "outer_task_raises" ("state", "last_at");
--> statement-breakpoint
CREATE INDEX "outer_task_returns_source" ON "outer_task_returns" ("source_task_id", "admitted_at");
--> statement-breakpoint
CREATE INDEX "outer_task_returns_source_recipient_sequence_idx" ON "outer_task_returns" ("source_task_id", "task_id", "sequence", "admitted_at", "entry_id");
--> statement-breakpoint
CREATE INDEX "outer_task_trigger_sources_source_idx" ON "outer_task_trigger_sources" ("source_kind", "source_ref");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_task_webhook_endpoint_idx" ON "outer_task_webhook_subscriptions" ("endpoint_id");
--> statement-breakpoint
CREATE INDEX "outer_task_webhook_task_idx" ON "outer_task_webhook_subscriptions" ("task_id", "trigger_key");
--> statement-breakpoint
CREATE INDEX "outer_tasks_due_idx" ON "outer_tasks" ("due_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_tasks_id_root_uidx" ON "outer_tasks" ("task_id", "root_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_tasks_id_tenant_uidx" ON "outer_tasks" ("task_id", "person_id", "space_id");
--> statement-breakpoint
CREATE INDEX "outer_tasks_open_idx" ON "outer_tasks" ("settlement_json") WHERE "outer_tasks"."settlement_json" IS NULL;
--> statement-breakpoint
CREATE INDEX "outer_tasks_parent_idx" ON "outer_tasks" ("parent_id", "task_id");
--> statement-breakpoint
CREATE INDEX "outer_tasks_person_space_updated_idx" ON "outer_tasks" ("person_id", "space_id", "updated_at");
--> statement-breakpoint
CREATE INDEX "outer_tasks_root_updated_idx" ON "outer_tasks" ("root_id", "updated_at");
--> statement-breakpoint
CREATE INDEX "outer_tasks_space_declared_key_idx" ON "outer_tasks" ("space_id", "declared_key");
--> statement-breakpoint
CREATE INDEX "outer_tasks_space_idx" ON "outer_tasks" ("space_id", "task_id");
--> statement-breakpoint
CREATE INDEX "outer_tasks_space_updated_idx" ON "outer_tasks" ("space_id", "updated_at", "root_id");
--> statement-breakpoint
CREATE INDEX "outer_tool_program_executions_attempt_idx" ON "outer_tool_program_executions" ("task_id", "attempt_id");
--> statement-breakpoint
CREATE INDEX "outer_tool_program_executions_live_lease_idx" ON "outer_tool_program_executions" ("status", "runtime_lease_expires_at");
--> statement-breakpoint
CREATE INDEX "outer_tool_program_executions_pause_lease_idx" ON "outer_tool_program_executions" ("status", "pause_lease_expires_at");
--> statement-breakpoint
CREATE INDEX "outer_tool_program_executions_retention_idx" ON "outer_tool_program_executions" ("retention_expires_at");
--> statement-breakpoint
CREATE INDEX "outer_tool_program_executions_status_retention_idx" ON "outer_tool_program_executions" ("status", "retention_expires_at");
--> statement-breakpoint
CREATE INDEX "outer_tool_program_public_trace_intents_pending_idx" ON "outer_tool_program_public_trace_intents" ("delivery_state", "admitted_at", "event_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_tool_program_public_trace_intents_ref_unique" ON "outer_tool_program_public_trace_intents" ("public_trace_ref");
--> statement-breakpoint
CREATE INDEX "outer_user_runtime_channel_outbound_acks_connection_idx" ON "outer_user_runtime_channel_outbound_acks" ("person_id", "connection_id");
--> statement-breakpoint
CREATE INDEX "outer_user_runtime_channels_user_id_idx" ON "outer_user_runtime_channels_v2" ("person_id", "id");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_user_spaces_owner_slug_uidx" ON "outer_user_spaces" ("owner_principal_kind", "owner_principal_id", "slug");
--> statement-breakpoint
CREATE INDEX "outer_user_spaces_owner_updated_idx" ON "outer_user_spaces" ("owner_principal_kind", "owner_principal_id", "updated_at");
--> statement-breakpoint
CREATE INDEX "outer_verified_fleet_rosters_retention_idx" ON "outer_verified_fleet_rosters" ("retain_until");
--> statement-breakpoint
CREATE INDEX "outer_webhook_delivery_failures_endpoint_idx" ON "outer_webhook_delivery_failures" ("endpoint_id", "reason", "occurred_at");
--> statement-breakpoint
CREATE INDEX "outer_webhook_endpoints_user_idx" ON "outer_webhook_endpoints" ("person_id", "id");
--> statement-breakpoint
CREATE UNIQUE INDEX "outer_webhook_probe_alerts_endpoint_reason_idx" ON "outer_webhook_probe_alerts" ("endpoint_id", "reason");
--> statement-breakpoint
CREATE TRIGGER outer_account_folder_preparations_delete_account_data_revision
AFTER DELETE ON outer_account_folder_preparations
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_account_folder_preparations_insert_account_data_revision
AFTER INSERT ON outer_account_folder_preparations
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_account_folder_preparations_update_account_data_revision
AFTER UPDATE ON outer_account_folder_preparations
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_admission_receipt_boundary_refs_immutable_delete
          BEFORE DELETE ON outer_admission_receipt_boundary_refs WHEN NOT (EXISTS (SELECT 1 FROM outer_admission_receipts receipt WHERE receipt.receipt_id = OLD.receipt_id AND (((EXISTS (SELECT 1 FROM outer_root_retention_erasure_admissions admission WHERE admission.root_id = receipt.root_id AND EXISTS (
    SELECT 1 FROM outer_retention_jobs job
    JOIN outer_retention_participant_operations operation ON operation.job_id = job.job_id
    JOIN outer_tasks root ON root.task_id = admission.root_id AND root.root_id = root.task_id
    WHERE job.job_id = admission.job_id AND job.status = 'deleting'
      AND operation.participant_id = 'core.execution-authority'
      AND operation.participant_id = admission.participant_id AND operation.status = 'prepared'
      AND operation.idempotency_key = admission.operation_idempotency_key
      AND json_extract(operation.state_json, '$.schemaVersion') = 'core-retention-participant-operation.v1'
      AND json_extract(operation.state_json, '$.status') = 'prepared'
      AND json_extract(operation.state_json, '$.idempotencyKey') = operation.idempotency_key
      AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.requiredParticipants') participant WHERE json_extract(participant.value, '$.participantId') = operation.participant_id AND operation.idempotency_key = job.idempotency_key || ':' || operation.participant_id || ':' || json_extract(participant.value, '$.participantVersion'))
      AND job.idempotency_key = admission.job_idempotency_key
      AND job.person_id = admission.person_id
      AND (root.person_id = job.person_id OR (json_extract(job.request_json, '$.dataClass') = 'space_delete' AND json_extract(job.request_json, '$.scope.kind') = 'space'))
      AND job.space_id = admission.space_id
      AND (root.space_id = job.space_id OR json_extract(job.request_json, '$.scope.kind') = 'user')
      AND job.policy_hash = admission.policy_hash
      AND job.inventory_watermark = admission.inventory_watermark
      AND (json_extract(job.request_json, '$.scope.spaceId') = job.space_id OR json_extract(job.request_json, '$.scope.kind') = 'user')
      AND json_extract(job.request_json, '$.inventoryWatermark') = job.inventory_watermark
      AND json_extract(job.request_json, '$.dataClass') IN ('terminal_task', 'space_delete', 'task_delete', 'user_delete')
      AND (
        (json_extract(job.request_json, '$.scope.kind') = 'root' AND json_extract(job.request_json, '$.scope.rootId') = root.root_id)
        OR (json_extract(job.request_json, '$.scope.kind') = 'task_set' AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.scope.rootIds') selected WHERE selected.value = root.root_id))
        OR json_extract(job.request_json, '$.scope.kind') = 'space'
        OR (json_extract(job.request_json, '$.scope.kind') = 'user' AND json_extract(job.request_json, '$.scope.personId') = job.person_id)
      )
  )) OR EXISTS (SELECT 1 FROM outer_fleet_facts purge JOIN outer_tasks purged ON purged.task_id = receipt.root_id AND purged.root_id = purged.task_id WHERE purge.scope_kind = 'space' AND purge.scope_identity_id = purged.space_id AND purge.record_family = 'conversation' AND purge.record_schema_version IN ('task.purged.v1') AND purge.record_ref = receipt.root_id)) OR (EXISTS (SELECT 1 FROM outer_root_retention_erasure_admissions admission WHERE admission.root_id = receipt.dedicated_root_id AND EXISTS (
    SELECT 1 FROM outer_retention_jobs job
    JOIN outer_retention_participant_operations operation ON operation.job_id = job.job_id
    JOIN outer_tasks root ON root.task_id = admission.root_id AND root.root_id = root.task_id
    WHERE job.job_id = admission.job_id AND job.status = 'deleting'
      AND operation.participant_id = 'core.execution-authority'
      AND operation.participant_id = admission.participant_id AND operation.status = 'prepared'
      AND operation.idempotency_key = admission.operation_idempotency_key
      AND json_extract(operation.state_json, '$.schemaVersion') = 'core-retention-participant-operation.v1'
      AND json_extract(operation.state_json, '$.status') = 'prepared'
      AND json_extract(operation.state_json, '$.idempotencyKey') = operation.idempotency_key
      AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.requiredParticipants') participant WHERE json_extract(participant.value, '$.participantId') = operation.participant_id AND operation.idempotency_key = job.idempotency_key || ':' || operation.participant_id || ':' || json_extract(participant.value, '$.participantVersion'))
      AND job.idempotency_key = admission.job_idempotency_key
      AND job.person_id = admission.person_id
      AND (root.person_id = job.person_id OR (json_extract(job.request_json, '$.dataClass') = 'space_delete' AND json_extract(job.request_json, '$.scope.kind') = 'space'))
      AND job.space_id = admission.space_id
      AND (root.space_id = job.space_id OR json_extract(job.request_json, '$.scope.kind') = 'user')
      AND job.policy_hash = admission.policy_hash
      AND job.inventory_watermark = admission.inventory_watermark
      AND (json_extract(job.request_json, '$.scope.spaceId') = job.space_id OR json_extract(job.request_json, '$.scope.kind') = 'user')
      AND json_extract(job.request_json, '$.inventoryWatermark') = job.inventory_watermark
      AND json_extract(job.request_json, '$.dataClass') IN ('terminal_task', 'space_delete', 'task_delete', 'user_delete')
      AND (
        (json_extract(job.request_json, '$.scope.kind') = 'root' AND json_extract(job.request_json, '$.scope.rootId') = root.root_id)
        OR (json_extract(job.request_json, '$.scope.kind') = 'task_set' AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.scope.rootIds') selected WHERE selected.value = root.root_id))
        OR json_extract(job.request_json, '$.scope.kind') = 'space'
        OR (json_extract(job.request_json, '$.scope.kind') = 'user' AND json_extract(job.request_json, '$.scope.personId') = job.person_id)
      )
  )) OR EXISTS (SELECT 1 FROM outer_fleet_facts purge JOIN outer_tasks purged ON purged.task_id = receipt.dedicated_root_id AND purged.root_id = purged.task_id WHERE purge.scope_kind = 'space' AND purge.scope_identity_id = purged.space_id AND purge.record_family = 'conversation' AND purge.record_schema_version IN ('task.purged.v1') AND purge.record_ref = receipt.dedicated_root_id)) OR (EXISTS (SELECT 1 FROM outer_root_retention_erasure_admissions admission WHERE admission.root_id = receipt.source_root_id AND EXISTS (
    SELECT 1 FROM outer_retention_jobs job
    JOIN outer_retention_participant_operations operation ON operation.job_id = job.job_id
    JOIN outer_tasks root ON root.task_id = admission.root_id AND root.root_id = root.task_id
    WHERE job.job_id = admission.job_id AND job.status = 'deleting'
      AND operation.participant_id = 'core.execution-authority'
      AND operation.participant_id = admission.participant_id AND operation.status = 'prepared'
      AND operation.idempotency_key = admission.operation_idempotency_key
      AND json_extract(operation.state_json, '$.schemaVersion') = 'core-retention-participant-operation.v1'
      AND json_extract(operation.state_json, '$.status') = 'prepared'
      AND json_extract(operation.state_json, '$.idempotencyKey') = operation.idempotency_key
      AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.requiredParticipants') participant WHERE json_extract(participant.value, '$.participantId') = operation.participant_id AND operation.idempotency_key = job.idempotency_key || ':' || operation.participant_id || ':' || json_extract(participant.value, '$.participantVersion'))
      AND job.idempotency_key = admission.job_idempotency_key
      AND job.person_id = admission.person_id
      AND (root.person_id = job.person_id OR (json_extract(job.request_json, '$.dataClass') = 'space_delete' AND json_extract(job.request_json, '$.scope.kind') = 'space'))
      AND job.space_id = admission.space_id
      AND (root.space_id = job.space_id OR json_extract(job.request_json, '$.scope.kind') = 'user')
      AND job.policy_hash = admission.policy_hash
      AND job.inventory_watermark = admission.inventory_watermark
      AND (json_extract(job.request_json, '$.scope.spaceId') = job.space_id OR json_extract(job.request_json, '$.scope.kind') = 'user')
      AND json_extract(job.request_json, '$.inventoryWatermark') = job.inventory_watermark
      AND json_extract(job.request_json, '$.dataClass') IN ('terminal_task', 'space_delete', 'task_delete', 'user_delete')
      AND (
        (json_extract(job.request_json, '$.scope.kind') = 'root' AND json_extract(job.request_json, '$.scope.rootId') = root.root_id)
        OR (json_extract(job.request_json, '$.scope.kind') = 'task_set' AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.scope.rootIds') selected WHERE selected.value = root.root_id))
        OR json_extract(job.request_json, '$.scope.kind') = 'space'
        OR (json_extract(job.request_json, '$.scope.kind') = 'user' AND json_extract(job.request_json, '$.scope.personId') = job.person_id)
      )
  )) OR EXISTS (SELECT 1 FROM outer_fleet_facts purge JOIN outer_tasks purged ON purged.task_id = receipt.source_root_id AND purged.root_id = purged.task_id WHERE purge.scope_kind = 'space' AND purge.scope_identity_id = purged.space_id AND purge.record_family = 'conversation' AND purge.record_schema_version IN ('task.purged.v1') AND purge.record_ref = receipt.source_root_id))) AND (receipt.root_id IS NULL OR (EXISTS (SELECT 1 FROM outer_root_retention_erasure_admissions admission WHERE admission.root_id = receipt.root_id AND EXISTS (
    SELECT 1 FROM outer_retention_jobs job
    JOIN outer_retention_participant_operations operation ON operation.job_id = job.job_id
    JOIN outer_tasks root ON root.task_id = admission.root_id AND root.root_id = root.task_id
    WHERE job.job_id = admission.job_id AND job.status = 'deleting'
      AND operation.participant_id = 'core.execution-authority'
      AND operation.participant_id = admission.participant_id AND operation.status = 'prepared'
      AND operation.idempotency_key = admission.operation_idempotency_key
      AND json_extract(operation.state_json, '$.schemaVersion') = 'core-retention-participant-operation.v1'
      AND json_extract(operation.state_json, '$.status') = 'prepared'
      AND json_extract(operation.state_json, '$.idempotencyKey') = operation.idempotency_key
      AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.requiredParticipants') participant WHERE json_extract(participant.value, '$.participantId') = operation.participant_id AND operation.idempotency_key = job.idempotency_key || ':' || operation.participant_id || ':' || json_extract(participant.value, '$.participantVersion'))
      AND job.idempotency_key = admission.job_idempotency_key
      AND job.person_id = admission.person_id
      AND (root.person_id = job.person_id OR (json_extract(job.request_json, '$.dataClass') = 'space_delete' AND json_extract(job.request_json, '$.scope.kind') = 'space'))
      AND job.space_id = admission.space_id
      AND (root.space_id = job.space_id OR json_extract(job.request_json, '$.scope.kind') = 'user')
      AND job.policy_hash = admission.policy_hash
      AND job.inventory_watermark = admission.inventory_watermark
      AND (json_extract(job.request_json, '$.scope.spaceId') = job.space_id OR json_extract(job.request_json, '$.scope.kind') = 'user')
      AND json_extract(job.request_json, '$.inventoryWatermark') = job.inventory_watermark
      AND json_extract(job.request_json, '$.dataClass') IN ('terminal_task', 'space_delete', 'task_delete', 'user_delete')
      AND (
        (json_extract(job.request_json, '$.scope.kind') = 'root' AND json_extract(job.request_json, '$.scope.rootId') = root.root_id)
        OR (json_extract(job.request_json, '$.scope.kind') = 'task_set' AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.scope.rootIds') selected WHERE selected.value = root.root_id))
        OR json_extract(job.request_json, '$.scope.kind') = 'space'
        OR (json_extract(job.request_json, '$.scope.kind') = 'user' AND json_extract(job.request_json, '$.scope.personId') = job.person_id)
      )
  )) OR EXISTS (SELECT 1 FROM outer_fleet_facts purge JOIN outer_tasks purged ON purged.task_id = receipt.root_id AND purged.root_id = purged.task_id WHERE purge.scope_kind = 'space' AND purge.scope_identity_id = purged.space_id AND purge.record_family = 'conversation' AND purge.record_schema_version IN ('task.purged.v1') AND purge.record_ref = receipt.root_id))) AND (receipt.dedicated_root_id IS NULL OR (EXISTS (SELECT 1 FROM outer_root_retention_erasure_admissions admission WHERE admission.root_id = receipt.dedicated_root_id AND EXISTS (
    SELECT 1 FROM outer_retention_jobs job
    JOIN outer_retention_participant_operations operation ON operation.job_id = job.job_id
    JOIN outer_tasks root ON root.task_id = admission.root_id AND root.root_id = root.task_id
    WHERE job.job_id = admission.job_id AND job.status = 'deleting'
      AND operation.participant_id = 'core.execution-authority'
      AND operation.participant_id = admission.participant_id AND operation.status = 'prepared'
      AND operation.idempotency_key = admission.operation_idempotency_key
      AND json_extract(operation.state_json, '$.schemaVersion') = 'core-retention-participant-operation.v1'
      AND json_extract(operation.state_json, '$.status') = 'prepared'
      AND json_extract(operation.state_json, '$.idempotencyKey') = operation.idempotency_key
      AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.requiredParticipants') participant WHERE json_extract(participant.value, '$.participantId') = operation.participant_id AND operation.idempotency_key = job.idempotency_key || ':' || operation.participant_id || ':' || json_extract(participant.value, '$.participantVersion'))
      AND job.idempotency_key = admission.job_idempotency_key
      AND job.person_id = admission.person_id
      AND (root.person_id = job.person_id OR (json_extract(job.request_json, '$.dataClass') = 'space_delete' AND json_extract(job.request_json, '$.scope.kind') = 'space'))
      AND job.space_id = admission.space_id
      AND (root.space_id = job.space_id OR json_extract(job.request_json, '$.scope.kind') = 'user')
      AND job.policy_hash = admission.policy_hash
      AND job.inventory_watermark = admission.inventory_watermark
      AND (json_extract(job.request_json, '$.scope.spaceId') = job.space_id OR json_extract(job.request_json, '$.scope.kind') = 'user')
      AND json_extract(job.request_json, '$.inventoryWatermark') = job.inventory_watermark
      AND json_extract(job.request_json, '$.dataClass') IN ('terminal_task', 'space_delete', 'task_delete', 'user_delete')
      AND (
        (json_extract(job.request_json, '$.scope.kind') = 'root' AND json_extract(job.request_json, '$.scope.rootId') = root.root_id)
        OR (json_extract(job.request_json, '$.scope.kind') = 'task_set' AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.scope.rootIds') selected WHERE selected.value = root.root_id))
        OR json_extract(job.request_json, '$.scope.kind') = 'space'
        OR (json_extract(job.request_json, '$.scope.kind') = 'user' AND json_extract(job.request_json, '$.scope.personId') = job.person_id)
      )
  )) OR EXISTS (SELECT 1 FROM outer_fleet_facts purge JOIN outer_tasks purged ON purged.task_id = receipt.dedicated_root_id AND purged.root_id = purged.task_id WHERE purge.scope_kind = 'space' AND purge.scope_identity_id = purged.space_id AND purge.record_family = 'conversation' AND purge.record_schema_version IN ('task.purged.v1') AND purge.record_ref = receipt.dedicated_root_id))))))
          BEGIN
            SELECT RAISE(ABORT, 'authoring admission record is immutable');
          END;
--> statement-breakpoint
CREATE TRIGGER outer_admission_receipt_boundary_refs_immutable_update
          BEFORE UPDATE ON outer_admission_receipt_boundary_refs
          BEGIN
            SELECT RAISE(ABORT, 'authoring admission record is immutable');
          END;
--> statement-breakpoint
CREATE TRIGGER outer_admission_receipts_immutable_delete
          BEFORE DELETE ON outer_admission_receipts WHEN NOT (((EXISTS (SELECT 1 FROM outer_root_retention_erasure_admissions admission WHERE admission.root_id = OLD.root_id AND EXISTS (
    SELECT 1 FROM outer_retention_jobs job
    JOIN outer_retention_participant_operations operation ON operation.job_id = job.job_id
    JOIN outer_tasks root ON root.task_id = admission.root_id AND root.root_id = root.task_id
    WHERE job.job_id = admission.job_id AND job.status = 'deleting'
      AND operation.participant_id = 'core.execution-authority'
      AND operation.participant_id = admission.participant_id AND operation.status = 'prepared'
      AND operation.idempotency_key = admission.operation_idempotency_key
      AND json_extract(operation.state_json, '$.schemaVersion') = 'core-retention-participant-operation.v1'
      AND json_extract(operation.state_json, '$.status') = 'prepared'
      AND json_extract(operation.state_json, '$.idempotencyKey') = operation.idempotency_key
      AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.requiredParticipants') participant WHERE json_extract(participant.value, '$.participantId') = operation.participant_id AND operation.idempotency_key = job.idempotency_key || ':' || operation.participant_id || ':' || json_extract(participant.value, '$.participantVersion'))
      AND job.idempotency_key = admission.job_idempotency_key
      AND job.person_id = admission.person_id
      AND (root.person_id = job.person_id OR (json_extract(job.request_json, '$.dataClass') = 'space_delete' AND json_extract(job.request_json, '$.scope.kind') = 'space'))
      AND job.space_id = admission.space_id
      AND (root.space_id = job.space_id OR json_extract(job.request_json, '$.scope.kind') = 'user')
      AND job.policy_hash = admission.policy_hash
      AND job.inventory_watermark = admission.inventory_watermark
      AND (json_extract(job.request_json, '$.scope.spaceId') = job.space_id OR json_extract(job.request_json, '$.scope.kind') = 'user')
      AND json_extract(job.request_json, '$.inventoryWatermark') = job.inventory_watermark
      AND json_extract(job.request_json, '$.dataClass') IN ('terminal_task', 'space_delete', 'task_delete', 'user_delete')
      AND (
        (json_extract(job.request_json, '$.scope.kind') = 'root' AND json_extract(job.request_json, '$.scope.rootId') = root.root_id)
        OR (json_extract(job.request_json, '$.scope.kind') = 'task_set' AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.scope.rootIds') selected WHERE selected.value = root.root_id))
        OR json_extract(job.request_json, '$.scope.kind') = 'space'
        OR (json_extract(job.request_json, '$.scope.kind') = 'user' AND json_extract(job.request_json, '$.scope.personId') = job.person_id)
      )
  )) OR EXISTS (SELECT 1 FROM outer_fleet_facts purge JOIN outer_tasks purged ON purged.task_id = OLD.root_id AND purged.root_id = purged.task_id WHERE purge.scope_kind = 'space' AND purge.scope_identity_id = purged.space_id AND purge.record_family = 'conversation' AND purge.record_schema_version IN ('task.purged.v1') AND purge.record_ref = OLD.root_id)) OR (EXISTS (SELECT 1 FROM outer_root_retention_erasure_admissions admission WHERE admission.root_id = OLD.dedicated_root_id AND EXISTS (
    SELECT 1 FROM outer_retention_jobs job
    JOIN outer_retention_participant_operations operation ON operation.job_id = job.job_id
    JOIN outer_tasks root ON root.task_id = admission.root_id AND root.root_id = root.task_id
    WHERE job.job_id = admission.job_id AND job.status = 'deleting'
      AND operation.participant_id = 'core.execution-authority'
      AND operation.participant_id = admission.participant_id AND operation.status = 'prepared'
      AND operation.idempotency_key = admission.operation_idempotency_key
      AND json_extract(operation.state_json, '$.schemaVersion') = 'core-retention-participant-operation.v1'
      AND json_extract(operation.state_json, '$.status') = 'prepared'
      AND json_extract(operation.state_json, '$.idempotencyKey') = operation.idempotency_key
      AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.requiredParticipants') participant WHERE json_extract(participant.value, '$.participantId') = operation.participant_id AND operation.idempotency_key = job.idempotency_key || ':' || operation.participant_id || ':' || json_extract(participant.value, '$.participantVersion'))
      AND job.idempotency_key = admission.job_idempotency_key
      AND job.person_id = admission.person_id
      AND (root.person_id = job.person_id OR (json_extract(job.request_json, '$.dataClass') = 'space_delete' AND json_extract(job.request_json, '$.scope.kind') = 'space'))
      AND job.space_id = admission.space_id
      AND (root.space_id = job.space_id OR json_extract(job.request_json, '$.scope.kind') = 'user')
      AND job.policy_hash = admission.policy_hash
      AND job.inventory_watermark = admission.inventory_watermark
      AND (json_extract(job.request_json, '$.scope.spaceId') = job.space_id OR json_extract(job.request_json, '$.scope.kind') = 'user')
      AND json_extract(job.request_json, '$.inventoryWatermark') = job.inventory_watermark
      AND json_extract(job.request_json, '$.dataClass') IN ('terminal_task', 'space_delete', 'task_delete', 'user_delete')
      AND (
        (json_extract(job.request_json, '$.scope.kind') = 'root' AND json_extract(job.request_json, '$.scope.rootId') = root.root_id)
        OR (json_extract(job.request_json, '$.scope.kind') = 'task_set' AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.scope.rootIds') selected WHERE selected.value = root.root_id))
        OR json_extract(job.request_json, '$.scope.kind') = 'space'
        OR (json_extract(job.request_json, '$.scope.kind') = 'user' AND json_extract(job.request_json, '$.scope.personId') = job.person_id)
      )
  )) OR EXISTS (SELECT 1 FROM outer_fleet_facts purge JOIN outer_tasks purged ON purged.task_id = OLD.dedicated_root_id AND purged.root_id = purged.task_id WHERE purge.scope_kind = 'space' AND purge.scope_identity_id = purged.space_id AND purge.record_family = 'conversation' AND purge.record_schema_version IN ('task.purged.v1') AND purge.record_ref = OLD.dedicated_root_id)) OR (EXISTS (SELECT 1 FROM outer_root_retention_erasure_admissions admission WHERE admission.root_id = OLD.source_root_id AND EXISTS (
    SELECT 1 FROM outer_retention_jobs job
    JOIN outer_retention_participant_operations operation ON operation.job_id = job.job_id
    JOIN outer_tasks root ON root.task_id = admission.root_id AND root.root_id = root.task_id
    WHERE job.job_id = admission.job_id AND job.status = 'deleting'
      AND operation.participant_id = 'core.execution-authority'
      AND operation.participant_id = admission.participant_id AND operation.status = 'prepared'
      AND operation.idempotency_key = admission.operation_idempotency_key
      AND json_extract(operation.state_json, '$.schemaVersion') = 'core-retention-participant-operation.v1'
      AND json_extract(operation.state_json, '$.status') = 'prepared'
      AND json_extract(operation.state_json, '$.idempotencyKey') = operation.idempotency_key
      AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.requiredParticipants') participant WHERE json_extract(participant.value, '$.participantId') = operation.participant_id AND operation.idempotency_key = job.idempotency_key || ':' || operation.participant_id || ':' || json_extract(participant.value, '$.participantVersion'))
      AND job.idempotency_key = admission.job_idempotency_key
      AND job.person_id = admission.person_id
      AND (root.person_id = job.person_id OR (json_extract(job.request_json, '$.dataClass') = 'space_delete' AND json_extract(job.request_json, '$.scope.kind') = 'space'))
      AND job.space_id = admission.space_id
      AND (root.space_id = job.space_id OR json_extract(job.request_json, '$.scope.kind') = 'user')
      AND job.policy_hash = admission.policy_hash
      AND job.inventory_watermark = admission.inventory_watermark
      AND (json_extract(job.request_json, '$.scope.spaceId') = job.space_id OR json_extract(job.request_json, '$.scope.kind') = 'user')
      AND json_extract(job.request_json, '$.inventoryWatermark') = job.inventory_watermark
      AND json_extract(job.request_json, '$.dataClass') IN ('terminal_task', 'space_delete', 'task_delete', 'user_delete')
      AND (
        (json_extract(job.request_json, '$.scope.kind') = 'root' AND json_extract(job.request_json, '$.scope.rootId') = root.root_id)
        OR (json_extract(job.request_json, '$.scope.kind') = 'task_set' AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.scope.rootIds') selected WHERE selected.value = root.root_id))
        OR json_extract(job.request_json, '$.scope.kind') = 'space'
        OR (json_extract(job.request_json, '$.scope.kind') = 'user' AND json_extract(job.request_json, '$.scope.personId') = job.person_id)
      )
  )) OR EXISTS (SELECT 1 FROM outer_fleet_facts purge JOIN outer_tasks purged ON purged.task_id = OLD.source_root_id AND purged.root_id = purged.task_id WHERE purge.scope_kind = 'space' AND purge.scope_identity_id = purged.space_id AND purge.record_family = 'conversation' AND purge.record_schema_version IN ('task.purged.v1') AND purge.record_ref = OLD.source_root_id))) AND (OLD.root_id IS NULL OR (EXISTS (SELECT 1 FROM outer_root_retention_erasure_admissions admission WHERE admission.root_id = OLD.root_id AND EXISTS (
    SELECT 1 FROM outer_retention_jobs job
    JOIN outer_retention_participant_operations operation ON operation.job_id = job.job_id
    JOIN outer_tasks root ON root.task_id = admission.root_id AND root.root_id = root.task_id
    WHERE job.job_id = admission.job_id AND job.status = 'deleting'
      AND operation.participant_id = 'core.execution-authority'
      AND operation.participant_id = admission.participant_id AND operation.status = 'prepared'
      AND operation.idempotency_key = admission.operation_idempotency_key
      AND json_extract(operation.state_json, '$.schemaVersion') = 'core-retention-participant-operation.v1'
      AND json_extract(operation.state_json, '$.status') = 'prepared'
      AND json_extract(operation.state_json, '$.idempotencyKey') = operation.idempotency_key
      AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.requiredParticipants') participant WHERE json_extract(participant.value, '$.participantId') = operation.participant_id AND operation.idempotency_key = job.idempotency_key || ':' || operation.participant_id || ':' || json_extract(participant.value, '$.participantVersion'))
      AND job.idempotency_key = admission.job_idempotency_key
      AND job.person_id = admission.person_id
      AND (root.person_id = job.person_id OR (json_extract(job.request_json, '$.dataClass') = 'space_delete' AND json_extract(job.request_json, '$.scope.kind') = 'space'))
      AND job.space_id = admission.space_id
      AND (root.space_id = job.space_id OR json_extract(job.request_json, '$.scope.kind') = 'user')
      AND job.policy_hash = admission.policy_hash
      AND job.inventory_watermark = admission.inventory_watermark
      AND (json_extract(job.request_json, '$.scope.spaceId') = job.space_id OR json_extract(job.request_json, '$.scope.kind') = 'user')
      AND json_extract(job.request_json, '$.inventoryWatermark') = job.inventory_watermark
      AND json_extract(job.request_json, '$.dataClass') IN ('terminal_task', 'space_delete', 'task_delete', 'user_delete')
      AND (
        (json_extract(job.request_json, '$.scope.kind') = 'root' AND json_extract(job.request_json, '$.scope.rootId') = root.root_id)
        OR (json_extract(job.request_json, '$.scope.kind') = 'task_set' AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.scope.rootIds') selected WHERE selected.value = root.root_id))
        OR json_extract(job.request_json, '$.scope.kind') = 'space'
        OR (json_extract(job.request_json, '$.scope.kind') = 'user' AND json_extract(job.request_json, '$.scope.personId') = job.person_id)
      )
  )) OR EXISTS (SELECT 1 FROM outer_fleet_facts purge JOIN outer_tasks purged ON purged.task_id = OLD.root_id AND purged.root_id = purged.task_id WHERE purge.scope_kind = 'space' AND purge.scope_identity_id = purged.space_id AND purge.record_family = 'conversation' AND purge.record_schema_version IN ('task.purged.v1') AND purge.record_ref = OLD.root_id))) AND (OLD.dedicated_root_id IS NULL OR (EXISTS (SELECT 1 FROM outer_root_retention_erasure_admissions admission WHERE admission.root_id = OLD.dedicated_root_id AND EXISTS (
    SELECT 1 FROM outer_retention_jobs job
    JOIN outer_retention_participant_operations operation ON operation.job_id = job.job_id
    JOIN outer_tasks root ON root.task_id = admission.root_id AND root.root_id = root.task_id
    WHERE job.job_id = admission.job_id AND job.status = 'deleting'
      AND operation.participant_id = 'core.execution-authority'
      AND operation.participant_id = admission.participant_id AND operation.status = 'prepared'
      AND operation.idempotency_key = admission.operation_idempotency_key
      AND json_extract(operation.state_json, '$.schemaVersion') = 'core-retention-participant-operation.v1'
      AND json_extract(operation.state_json, '$.status') = 'prepared'
      AND json_extract(operation.state_json, '$.idempotencyKey') = operation.idempotency_key
      AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.requiredParticipants') participant WHERE json_extract(participant.value, '$.participantId') = operation.participant_id AND operation.idempotency_key = job.idempotency_key || ':' || operation.participant_id || ':' || json_extract(participant.value, '$.participantVersion'))
      AND job.idempotency_key = admission.job_idempotency_key
      AND job.person_id = admission.person_id
      AND (root.person_id = job.person_id OR (json_extract(job.request_json, '$.dataClass') = 'space_delete' AND json_extract(job.request_json, '$.scope.kind') = 'space'))
      AND job.space_id = admission.space_id
      AND (root.space_id = job.space_id OR json_extract(job.request_json, '$.scope.kind') = 'user')
      AND job.policy_hash = admission.policy_hash
      AND job.inventory_watermark = admission.inventory_watermark
      AND (json_extract(job.request_json, '$.scope.spaceId') = job.space_id OR json_extract(job.request_json, '$.scope.kind') = 'user')
      AND json_extract(job.request_json, '$.inventoryWatermark') = job.inventory_watermark
      AND json_extract(job.request_json, '$.dataClass') IN ('terminal_task', 'space_delete', 'task_delete', 'user_delete')
      AND (
        (json_extract(job.request_json, '$.scope.kind') = 'root' AND json_extract(job.request_json, '$.scope.rootId') = root.root_id)
        OR (json_extract(job.request_json, '$.scope.kind') = 'task_set' AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.scope.rootIds') selected WHERE selected.value = root.root_id))
        OR json_extract(job.request_json, '$.scope.kind') = 'space'
        OR (json_extract(job.request_json, '$.scope.kind') = 'user' AND json_extract(job.request_json, '$.scope.personId') = job.person_id)
      )
  )) OR EXISTS (SELECT 1 FROM outer_fleet_facts purge JOIN outer_tasks purged ON purged.task_id = OLD.dedicated_root_id AND purged.root_id = purged.task_id WHERE purge.scope_kind = 'space' AND purge.scope_identity_id = purged.space_id AND purge.record_family = 'conversation' AND purge.record_schema_version IN ('task.purged.v1') AND purge.record_ref = OLD.dedicated_root_id))))
          BEGIN
            SELECT RAISE(ABORT, 'authoring admission record is immutable');
          END;
--> statement-breakpoint
CREATE TRIGGER outer_admission_receipts_immutable_update
          BEFORE UPDATE ON outer_admission_receipts
          BEGIN
            SELECT RAISE(ABORT, 'authoring admission record is immutable');
          END;
--> statement-breakpoint
CREATE TRIGGER outer_authoring_address_evidence_refs_immutable_delete
          BEFORE DELETE ON outer_authoring_address_evidence_refs WHEN NOT (EXISTS (SELECT 1 FROM outer_authoring_addresses address WHERE address.authoring_address_id = OLD.authoring_address_id AND (EXISTS (SELECT 1 FROM outer_root_retention_erasure_admissions admission WHERE admission.root_id = address.root_id AND EXISTS (
    SELECT 1 FROM outer_retention_jobs job
    JOIN outer_retention_participant_operations operation ON operation.job_id = job.job_id
    JOIN outer_tasks root ON root.task_id = admission.root_id AND root.root_id = root.task_id
    WHERE job.job_id = admission.job_id AND job.status = 'deleting'
      AND operation.participant_id = 'core.execution-authority'
      AND operation.participant_id = admission.participant_id AND operation.status = 'prepared'
      AND operation.idempotency_key = admission.operation_idempotency_key
      AND json_extract(operation.state_json, '$.schemaVersion') = 'core-retention-participant-operation.v1'
      AND json_extract(operation.state_json, '$.status') = 'prepared'
      AND json_extract(operation.state_json, '$.idempotencyKey') = operation.idempotency_key
      AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.requiredParticipants') participant WHERE json_extract(participant.value, '$.participantId') = operation.participant_id AND operation.idempotency_key = job.idempotency_key || ':' || operation.participant_id || ':' || json_extract(participant.value, '$.participantVersion'))
      AND job.idempotency_key = admission.job_idempotency_key
      AND job.person_id = admission.person_id
      AND (root.person_id = job.person_id OR (json_extract(job.request_json, '$.dataClass') = 'space_delete' AND json_extract(job.request_json, '$.scope.kind') = 'space'))
      AND job.space_id = admission.space_id
      AND (root.space_id = job.space_id OR json_extract(job.request_json, '$.scope.kind') = 'user')
      AND job.policy_hash = admission.policy_hash
      AND job.inventory_watermark = admission.inventory_watermark
      AND (json_extract(job.request_json, '$.scope.spaceId') = job.space_id OR json_extract(job.request_json, '$.scope.kind') = 'user')
      AND json_extract(job.request_json, '$.inventoryWatermark') = job.inventory_watermark
      AND json_extract(job.request_json, '$.dataClass') IN ('terminal_task', 'space_delete', 'task_delete', 'user_delete')
      AND (
        (json_extract(job.request_json, '$.scope.kind') = 'root' AND json_extract(job.request_json, '$.scope.rootId') = root.root_id)
        OR (json_extract(job.request_json, '$.scope.kind') = 'task_set' AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.scope.rootIds') selected WHERE selected.value = root.root_id))
        OR json_extract(job.request_json, '$.scope.kind') = 'space'
        OR (json_extract(job.request_json, '$.scope.kind') = 'user' AND json_extract(job.request_json, '$.scope.personId') = job.person_id)
      )
  )) OR EXISTS (SELECT 1 FROM outer_fleet_facts purge JOIN outer_tasks purged ON purged.task_id = address.root_id AND purged.root_id = purged.task_id WHERE purge.scope_kind = 'space' AND purge.scope_identity_id = purged.space_id AND purge.record_family = 'conversation' AND purge.record_schema_version IN ('task.purged.v1') AND purge.record_ref = address.root_id))))
          BEGIN
            SELECT RAISE(ABORT, 'authoring admission record is immutable');
          END;
--> statement-breakpoint
CREATE TRIGGER outer_authoring_address_evidence_refs_immutable_update
          BEFORE UPDATE ON outer_authoring_address_evidence_refs
          BEGIN
            SELECT RAISE(ABORT, 'authoring admission record is immutable');
          END;
--> statement-breakpoint
CREATE TRIGGER outer_authoring_addresses_immutable_delete
          BEFORE DELETE ON outer_authoring_addresses WHEN NOT ((EXISTS (SELECT 1 FROM outer_root_retention_erasure_admissions admission WHERE admission.root_id = OLD.root_id AND EXISTS (
    SELECT 1 FROM outer_retention_jobs job
    JOIN outer_retention_participant_operations operation ON operation.job_id = job.job_id
    JOIN outer_tasks root ON root.task_id = admission.root_id AND root.root_id = root.task_id
    WHERE job.job_id = admission.job_id AND job.status = 'deleting'
      AND operation.participant_id = 'core.execution-authority'
      AND operation.participant_id = admission.participant_id AND operation.status = 'prepared'
      AND operation.idempotency_key = admission.operation_idempotency_key
      AND json_extract(operation.state_json, '$.schemaVersion') = 'core-retention-participant-operation.v1'
      AND json_extract(operation.state_json, '$.status') = 'prepared'
      AND json_extract(operation.state_json, '$.idempotencyKey') = operation.idempotency_key
      AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.requiredParticipants') participant WHERE json_extract(participant.value, '$.participantId') = operation.participant_id AND operation.idempotency_key = job.idempotency_key || ':' || operation.participant_id || ':' || json_extract(participant.value, '$.participantVersion'))
      AND job.idempotency_key = admission.job_idempotency_key
      AND job.person_id = admission.person_id
      AND (root.person_id = job.person_id OR (json_extract(job.request_json, '$.dataClass') = 'space_delete' AND json_extract(job.request_json, '$.scope.kind') = 'space'))
      AND job.space_id = admission.space_id
      AND (root.space_id = job.space_id OR json_extract(job.request_json, '$.scope.kind') = 'user')
      AND job.policy_hash = admission.policy_hash
      AND job.inventory_watermark = admission.inventory_watermark
      AND (json_extract(job.request_json, '$.scope.spaceId') = job.space_id OR json_extract(job.request_json, '$.scope.kind') = 'user')
      AND json_extract(job.request_json, '$.inventoryWatermark') = job.inventory_watermark
      AND json_extract(job.request_json, '$.dataClass') IN ('terminal_task', 'space_delete', 'task_delete', 'user_delete')
      AND (
        (json_extract(job.request_json, '$.scope.kind') = 'root' AND json_extract(job.request_json, '$.scope.rootId') = root.root_id)
        OR (json_extract(job.request_json, '$.scope.kind') = 'task_set' AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.scope.rootIds') selected WHERE selected.value = root.root_id))
        OR json_extract(job.request_json, '$.scope.kind') = 'space'
        OR (json_extract(job.request_json, '$.scope.kind') = 'user' AND json_extract(job.request_json, '$.scope.personId') = job.person_id)
      )
  )) OR EXISTS (SELECT 1 FROM outer_fleet_facts purge JOIN outer_tasks purged ON purged.task_id = OLD.root_id AND purged.root_id = purged.task_id WHERE purge.scope_kind = 'space' AND purge.scope_identity_id = purged.space_id AND purge.record_family = 'conversation' AND purge.record_schema_version IN ('task.purged.v1') AND purge.record_ref = OLD.root_id)))
          BEGIN
            SELECT RAISE(ABORT, 'authoring admission record is immutable');
          END;
--> statement-breakpoint
CREATE TRIGGER outer_authoring_addresses_immutable_update
          BEFORE UPDATE ON outer_authoring_addresses
          BEGIN
            SELECT RAISE(ABORT, 'authoring admission record is immutable');
          END;
--> statement-breakpoint
CREATE TRIGGER outer_collective_contexts_delete_account_data_revision
AFTER DELETE ON outer_collective_contexts
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_collective_contexts_insert_account_data_revision
AFTER INSERT ON outer_collective_contexts
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_collective_contexts_update_account_data_revision
AFTER UPDATE ON outer_collective_contexts
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_collective_gateways_delete_account_data_revision
AFTER DELETE ON outer_collective_gateways
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_collective_gateways_insert_account_data_revision
AFTER INSERT ON outer_collective_gateways
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_collective_gateways_update_account_data_revision
AFTER UPDATE ON outer_collective_gateways
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_collective_invites_delete_account_data_revision
AFTER DELETE ON outer_collective_invites
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_collective_invites_insert_account_data_revision
AFTER INSERT ON outer_collective_invites
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_collective_invites_update_account_data_revision
AFTER UPDATE ON outer_collective_invites
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_collective_memberships_delete_account_data_revision
AFTER DELETE ON outer_collective_memberships
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_collective_memberships_insert_account_data_revision
AFTER INSERT ON outer_collective_memberships
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_collective_memberships_update_account_data_revision
AFTER UPDATE ON outer_collective_memberships
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_collective_policies_delete_account_data_revision
AFTER DELETE ON outer_collective_policies
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_collective_policies_insert_account_data_revision
AFTER INSERT ON outer_collective_policies
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_collective_policies_update_account_data_revision
AFTER UPDATE ON outer_collective_policies
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_content_mentions_attempt_changed AFTER UPDATE OF view_json ON outer_execution_attempts BEGIN INSERT INTO outer_content_mention_changes (source, holder) SELECT 'attempt', NEW.attempt_id WHERE NOT EXISTS (SELECT 1 FROM outer_content_mention_changes WHERE source = 'attempt' AND holder = NEW.attempt_id); END;
--> statement-breakpoint
CREATE TRIGGER outer_content_mentions_attempt_removed AFTER DELETE ON outer_execution_attempts BEGIN DELETE FROM outer_content_mentions WHERE source = 'attempt' AND holder = OLD.attempt_id; DELETE FROM outer_content_mention_changes WHERE source = 'attempt' AND holder = OLD.attempt_id; END;
--> statement-breakpoint
CREATE TRIGGER outer_content_mentions_attempt_written AFTER INSERT ON outer_execution_attempts BEGIN INSERT INTO outer_content_mention_changes (source, holder) SELECT 'attempt', NEW.attempt_id WHERE NOT EXISTS (SELECT 1 FROM outer_content_mention_changes WHERE source = 'attempt' AND holder = NEW.attempt_id); END;
--> statement-breakpoint
CREATE TRIGGER outer_content_mentions_command_changed AFTER UPDATE OF payload_json ON outer_command_outbox BEGIN INSERT INTO outer_content_mention_changes (source, holder) SELECT 'command', NEW.command_id WHERE NOT EXISTS (SELECT 1 FROM outer_content_mention_changes WHERE source = 'command' AND holder = NEW.command_id); END;
--> statement-breakpoint
CREATE TRIGGER outer_content_mentions_command_removed AFTER DELETE ON outer_command_outbox BEGIN DELETE FROM outer_content_mentions WHERE source = 'command' AND holder = OLD.command_id; DELETE FROM outer_content_mention_changes WHERE source = 'command' AND holder = OLD.command_id; END;
--> statement-breakpoint
CREATE TRIGGER outer_content_mentions_command_written AFTER INSERT ON outer_command_outbox BEGIN INSERT INTO outer_content_mention_changes (source, holder) SELECT 'command', NEW.command_id WHERE NOT EXISTS (SELECT 1 FROM outer_content_mention_changes WHERE source = 'command' AND holder = NEW.command_id); END;
--> statement-breakpoint
CREATE TRIGGER outer_content_mentions_journal_content_changed AFTER UPDATE OF value_json ON outer_journal_content WHEN NEW.value_json LIKE '%sha256:%' OR OLD.value_json LIKE '%sha256:%' BEGIN INSERT INTO outer_content_mention_changes (source, holder) SELECT 'journal_content', NEW.digest WHERE NOT EXISTS (SELECT 1 FROM outer_content_mention_changes WHERE source = 'journal_content' AND holder = NEW.digest); END;
--> statement-breakpoint
CREATE TRIGGER outer_content_mentions_journal_content_removed AFTER DELETE ON outer_journal_content BEGIN DELETE FROM outer_content_mentions WHERE source = 'journal_content' AND holder = OLD.digest; DELETE FROM outer_content_mention_changes WHERE source = 'journal_content' AND holder = OLD.digest; END;
--> statement-breakpoint
CREATE TRIGGER outer_content_mentions_journal_content_written AFTER INSERT ON outer_journal_content WHEN NEW.value_json LIKE '%sha256:%' BEGIN INSERT INTO outer_content_mention_changes (source, holder) SELECT 'journal_content', NEW.digest WHERE NOT EXISTS (SELECT 1 FROM outer_content_mention_changes WHERE source = 'journal_content' AND holder = NEW.digest); END;
--> statement-breakpoint
CREATE TRIGGER outer_content_mentions_task_changed AFTER UPDATE OF definition_json, settlement_json, revision_json, initiating_refs_json, fork_turns_json, resources_json, folder_bindings_json ON outer_tasks BEGIN INSERT INTO outer_content_mention_changes (source, holder) SELECT 'task', NEW.task_id WHERE NOT EXISTS (SELECT 1 FROM outer_content_mention_changes WHERE source = 'task' AND holder = NEW.task_id); END;
--> statement-breakpoint
CREATE TRIGGER outer_content_mentions_task_removed AFTER DELETE ON outer_tasks BEGIN DELETE FROM outer_content_mentions WHERE source = 'task' AND holder = OLD.task_id; DELETE FROM outer_content_mention_changes WHERE source = 'task' AND holder = OLD.task_id; END;
--> statement-breakpoint
CREATE TRIGGER outer_content_mentions_task_written AFTER INSERT ON outer_tasks BEGIN INSERT INTO outer_content_mention_changes (source, holder) SELECT 'task', NEW.task_id WHERE NOT EXISTS (SELECT 1 FROM outer_content_mention_changes WHERE source = 'task' AND holder = NEW.task_id); END;
--> statement-breakpoint
CREATE TRIGGER outer_context_identities_delete_account_data_revision
AFTER DELETE ON outer_context_identities
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_context_identities_insert_account_data_revision
AFTER INSERT ON outer_context_identities
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_context_identities_update_account_data_revision
AFTER UPDATE ON outer_context_identities
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_execution_attempts_delete_root_retention_stale
AFTER DELETE ON outer_execution_attempts
BEGIN
  UPDATE outer_root_retention_states SET stale = 1 WHERE root_id = coalesce((SELECT root_id FROM outer_tasks WHERE task_id = OLD.task_id), OLD.task_id) AND stale = 0;
END;
--> statement-breakpoint
CREATE TRIGGER outer_execution_attempts_insert_root_retention_stale
AFTER INSERT ON outer_execution_attempts
BEGIN
  UPDATE outer_root_retention_states SET stale = 1 WHERE root_id = coalesce((SELECT root_id FROM outer_tasks WHERE task_id = NEW.task_id), NEW.task_id) AND stale = 0;
END;
--> statement-breakpoint
CREATE TRIGGER outer_execution_attempts_update_root_retention_stale
AFTER UPDATE ON outer_execution_attempts
BEGIN
  UPDATE outer_root_retention_states SET stale = 1 WHERE root_id = coalesce((SELECT root_id FROM outer_tasks WHERE task_id = NEW.task_id), NEW.task_id) AND stale = 0;
END;
--> statement-breakpoint
CREATE TRIGGER outer_fleet_facts_delete_account_data_revision
AFTER DELETE ON outer_fleet_facts
WHEN OLD.record_family IN ('configuration', 'fleet_trust', 'folder', 'seat', 'space_law') AND OLD.record_ref NOT LIKE 'task:%' AND OLD.record_schema_version NOT IN ('fleet-computer-author-law-binding.v1', 'fleet.roster.issued.v1', 'folder.head-advanced.v1', 'folder.version.recorded.v1', 'folder.folder.synced.v1')
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_fleet_facts_delete_root_retention_stale
AFTER DELETE ON outer_fleet_facts
WHEN OLD.record_ref LIKE 'task:%'
BEGIN
  UPDATE outer_root_retention_states SET stale = 1 WHERE root_id = coalesce((SELECT root_id FROM outer_tasks WHERE task_id = OLD.record_ref), OLD.record_ref) AND stale = 0;
END;
--> statement-breakpoint
CREATE TRIGGER outer_fleet_facts_insert_account_data_revision
AFTER INSERT ON outer_fleet_facts
WHEN NEW.record_family IN ('configuration', 'fleet_trust', 'folder', 'seat', 'space_law') AND NEW.record_ref NOT LIKE 'task:%' AND NEW.record_schema_version NOT IN ('fleet-computer-author-law-binding.v1', 'fleet.roster.issued.v1', 'folder.head-advanced.v1', 'folder.version.recorded.v1', 'folder.folder.synced.v1')
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_fleet_facts_insert_root_retention_stale
AFTER INSERT ON outer_fleet_facts
WHEN NEW.record_ref LIKE 'task:%'
BEGIN
  UPDATE outer_root_retention_states SET stale = 1 WHERE root_id = coalesce((SELECT root_id FROM outer_tasks WHERE task_id = NEW.record_ref), NEW.record_ref) AND stale = 0;
END;
--> statement-breakpoint
CREATE TRIGGER outer_fleet_facts_update_account_data_revision
AFTER UPDATE ON outer_fleet_facts
WHEN NEW.record_family IN ('configuration', 'fleet_trust', 'folder', 'seat', 'space_law') AND NEW.record_ref NOT LIKE 'task:%' AND NEW.record_schema_version NOT IN ('fleet-computer-author-law-binding.v1', 'fleet.roster.issued.v1', 'folder.head-advanced.v1', 'folder.version.recorded.v1', 'folder.folder.synced.v1')
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_ingress_arrivals_no_update BEFORE UPDATE ON outer_ingress_arrivals WHEN OLD.delivered_at IS NOT NULL OR NEW.delivered_at IS NULL OR NEW.arrival_id IS NOT OLD.arrival_id OR NEW.owner_principal_ref IS NOT OLD.owner_principal_ref OR NEW.source_instance_ref IS NOT OLD.source_instance_ref OR NEW.binding_scope_ref IS NOT OLD.binding_scope_ref OR NEW.surface_fingerprint IS NOT OLD.surface_fingerprint OR NEW.event IS NOT OLD.event OR NEW.identity_namespace IS NOT OLD.identity_namespace OR NEW.external_event_id IS NOT OLD.external_event_id OR NEW.revision_id IS NOT OLD.revision_id OR NEW.source_revision_fingerprint IS NOT OLD.source_revision_fingerprint OR NEW.arrival_ordinal IS NOT OLD.arrival_ordinal OR NEW.content_fingerprint IS NOT OLD.content_fingerprint OR NEW.payload_digest IS NOT OLD.payload_digest OR NEW.subject IS NOT OLD.subject OR NEW.received_at IS NOT OLD.received_at OR NEW.arrival_json IS NOT OLD.arrival_json BEGIN SELECT RAISE(ABORT, 'ingress arrivals are immutable except their one delivery mark'); END;
--> statement-breakpoint
CREATE TRIGGER outer_ingress_refusals_no_delete BEFORE DELETE ON outer_ingress_refusals BEGIN SELECT RAISE(ABORT, 'ingress refusals are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER outer_ingress_refusals_no_update BEFORE UPDATE ON outer_ingress_refusals BEGIN SELECT RAISE(ABORT, 'ingress refusals are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER outer_journal_content_delete_root_retention_stale
AFTER DELETE ON outer_journal_content
WHEN OLD.subject LIKE 'task:%'
BEGIN
  UPDATE outer_root_retention_states SET stale = 1 WHERE root_id = coalesce((SELECT root_id FROM outer_tasks WHERE task_id = OLD.subject), OLD.subject) AND stale = 0;
END;
--> statement-breakpoint
CREATE TRIGGER outer_journal_content_insert_root_retention_stale
AFTER INSERT ON outer_journal_content
WHEN NEW.subject LIKE 'task:%'
BEGIN
  UPDATE outer_root_retention_states SET stale = 1 WHERE root_id = coalesce((SELECT root_id FROM outer_tasks WHERE task_id = NEW.subject), NEW.subject) AND stale = 0;
END;
--> statement-breakpoint
CREATE TRIGGER outer_local_auth_context_bindings_delete_account_data_revision
AFTER DELETE ON outer_local_auth_context_bindings
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_local_auth_context_bindings_insert_account_data_revision
AFTER INSERT ON outer_local_auth_context_bindings
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_local_auth_context_bindings_update_account_data_revision
AFTER UPDATE ON outer_local_auth_context_bindings
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_plugin_version_answers_on_insert AFTER INSERT ON outer_request_task_projection WHEN NEW.status = 'resolved' AND json_type(NEW.payload_json, '$.pluginVersion') = 'object' BEGIN INSERT OR IGNORE INTO outer_plugin_version_answers (request_task_id) VALUES (NEW.request_task_id); END;
--> statement-breakpoint
CREATE TRIGGER outer_plugin_version_answers_on_update AFTER UPDATE OF status, response_json ON outer_request_task_projection WHEN NEW.status = 'resolved' AND json_type(NEW.payload_json, '$.pluginVersion') = 'object' AND (OLD.status IS NOT 'resolved' OR OLD.response_json IS NOT NEW.response_json) BEGIN INSERT OR IGNORE INTO outer_plugin_version_answers (request_task_id) VALUES (NEW.request_task_id); END;
--> statement-breakpoint
CREATE TRIGGER outer_request_task_projection_delete_root_retention_stale
AFTER DELETE ON outer_request_task_projection
BEGIN
  UPDATE outer_root_retention_states SET stale = 1 WHERE root_id = OLD.root_id AND stale = 0;
END;
--> statement-breakpoint
CREATE TRIGGER outer_request_task_projection_insert_root_retention_stale
AFTER INSERT ON outer_request_task_projection
BEGIN
  UPDATE outer_root_retention_states SET stale = 1 WHERE root_id = NEW.root_id AND stale = 0;
END;
--> statement-breakpoint
CREATE TRIGGER outer_request_task_projection_update_root_retention_stale
AFTER UPDATE ON outer_request_task_projection
BEGIN
  UPDATE outer_root_retention_states SET stale = 1 WHERE root_id = NEW.root_id AND stale = 0;
END;
--> statement-breakpoint
CREATE TRIGGER outer_retention_stream_owners_immutable_update
BEFORE UPDATE ON outer_retention_stream_owners
BEGIN
  SELECT RAISE(ABORT, 'retention stream owners are immutable');
END;
--> statement-breakpoint
CREATE TRIGGER outer_root_responsibility_graph_revisions_immutable_delete BEFORE DELETE ON outer_root_responsibility_graph_revisions WHEN NOT (EXISTS (SELECT 1 FROM outer_root_retention_erasure_admissions admission WHERE admission.root_id = OLD.root_id AND EXISTS (
    SELECT 1 FROM outer_retention_jobs job
    JOIN outer_retention_participant_operations operation ON operation.job_id = job.job_id
    JOIN outer_tasks root ON root.task_id = admission.root_id AND root.root_id = root.task_id
    WHERE job.job_id = admission.job_id AND job.status = 'deleting'
      AND operation.participant_id = 'core.execution-authority'
      AND operation.participant_id = admission.participant_id AND operation.status = 'prepared'
      AND operation.idempotency_key = admission.operation_idempotency_key
      AND json_extract(operation.state_json, '$.schemaVersion') = 'core-retention-participant-operation.v1'
      AND json_extract(operation.state_json, '$.status') = 'prepared'
      AND json_extract(operation.state_json, '$.idempotencyKey') = operation.idempotency_key
      AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.requiredParticipants') participant WHERE json_extract(participant.value, '$.participantId') = operation.participant_id AND operation.idempotency_key = job.idempotency_key || ':' || operation.participant_id || ':' || json_extract(participant.value, '$.participantVersion'))
      AND job.idempotency_key = admission.job_idempotency_key
      AND job.person_id = admission.person_id
      AND (root.person_id = job.person_id OR (json_extract(job.request_json, '$.dataClass') = 'space_delete' AND json_extract(job.request_json, '$.scope.kind') = 'space'))
      AND job.space_id = admission.space_id
      AND (root.space_id = job.space_id OR json_extract(job.request_json, '$.scope.kind') = 'user')
      AND job.policy_hash = admission.policy_hash
      AND job.inventory_watermark = admission.inventory_watermark
      AND (json_extract(job.request_json, '$.scope.spaceId') = job.space_id OR json_extract(job.request_json, '$.scope.kind') = 'user')
      AND json_extract(job.request_json, '$.inventoryWatermark') = job.inventory_watermark
      AND json_extract(job.request_json, '$.dataClass') IN ('terminal_task', 'space_delete', 'task_delete', 'user_delete')
      AND (
        (json_extract(job.request_json, '$.scope.kind') = 'root' AND json_extract(job.request_json, '$.scope.rootId') = root.root_id)
        OR (json_extract(job.request_json, '$.scope.kind') = 'task_set' AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.scope.rootIds') selected WHERE selected.value = root.root_id))
        OR json_extract(job.request_json, '$.scope.kind') = 'space'
        OR (json_extract(job.request_json, '$.scope.kind') = 'user' AND json_extract(job.request_json, '$.scope.personId') = job.person_id)
      )
  )) OR EXISTS (SELECT 1 FROM outer_fleet_facts purge JOIN outer_tasks purged ON purged.task_id = OLD.root_id AND purged.root_id = purged.task_id WHERE purge.scope_kind = 'space' AND purge.scope_identity_id = purged.space_id AND purge.record_family = 'conversation' AND purge.record_schema_version IN ('task.purged.v1') AND purge.record_ref = OLD.root_id)) BEGIN SELECT RAISE(ABORT, 'root Task authority history is immutable'); END;
--> statement-breakpoint
CREATE TRIGGER outer_root_responsibility_graph_revisions_immutable_update BEFORE UPDATE ON outer_root_responsibility_graph_revisions  BEGIN SELECT RAISE(ABORT, 'root Task authority history is immutable'); END;
--> statement-breakpoint
CREATE TRIGGER outer_root_responsibility_graph_revisions_sequence_guard BEFORE INSERT ON outer_root_responsibility_graph_revisions WHEN NEW.revision > 1 AND NOT EXISTS (SELECT 1 FROM outer_root_responsibility_graph_revisions prior WHERE prior.root_id = NEW.root_id AND prior.revision_id = NEW.expected_prior_head_revision_id AND prior.revision = NEW.revision - 1) BEGIN SELECT RAISE(ABORT, 'root Task authority revisions must be consecutive'); END;
--> statement-breakpoint
CREATE TRIGGER outer_root_retention_erasure_admission_guard BEFORE INSERT ON outer_root_retention_erasure_admissions WHEN NOT EXISTS (
    SELECT 1 FROM outer_retention_jobs job
    JOIN outer_retention_participant_operations operation ON operation.job_id = job.job_id
    JOIN outer_tasks root ON root.task_id = NEW.root_id AND root.root_id = root.task_id
    WHERE job.job_id = NEW.job_id AND job.status = 'deleting'
      AND operation.participant_id = 'core.execution-authority'
      AND operation.participant_id = NEW.participant_id AND operation.status = 'prepared'
      AND operation.idempotency_key = NEW.operation_idempotency_key
      AND json_extract(operation.state_json, '$.schemaVersion') = 'core-retention-participant-operation.v1'
      AND json_extract(operation.state_json, '$.status') = 'prepared'
      AND json_extract(operation.state_json, '$.idempotencyKey') = operation.idempotency_key
      AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.requiredParticipants') participant WHERE json_extract(participant.value, '$.participantId') = operation.participant_id AND operation.idempotency_key = job.idempotency_key || ':' || operation.participant_id || ':' || json_extract(participant.value, '$.participantVersion'))
      AND job.idempotency_key = NEW.job_idempotency_key
      AND job.person_id = NEW.person_id
      AND (root.person_id = job.person_id OR (json_extract(job.request_json, '$.dataClass') = 'space_delete' AND json_extract(job.request_json, '$.scope.kind') = 'space'))
      AND job.space_id = NEW.space_id
      AND (root.space_id = job.space_id OR json_extract(job.request_json, '$.scope.kind') = 'user')
      AND job.policy_hash = NEW.policy_hash
      AND job.inventory_watermark = NEW.inventory_watermark
      AND (json_extract(job.request_json, '$.scope.spaceId') = job.space_id OR json_extract(job.request_json, '$.scope.kind') = 'user')
      AND json_extract(job.request_json, '$.inventoryWatermark') = job.inventory_watermark
      AND json_extract(job.request_json, '$.dataClass') IN ('terminal_task', 'space_delete', 'task_delete', 'user_delete')
      AND (
        (json_extract(job.request_json, '$.scope.kind') = 'root' AND json_extract(job.request_json, '$.scope.rootId') = root.root_id)
        OR (json_extract(job.request_json, '$.scope.kind') = 'task_set' AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.scope.rootIds') selected WHERE selected.value = root.root_id))
        OR json_extract(job.request_json, '$.scope.kind') = 'space'
        OR (json_extract(job.request_json, '$.scope.kind') = 'user' AND json_extract(job.request_json, '$.scope.personId') = job.person_id)
      )
  ) BEGIN SELECT RAISE(ABORT, 'root Task erasure requires its deleting retention job and prepared authority operation'); END;
--> statement-breakpoint
CREATE TRIGGER outer_root_retention_erasure_admission_immutable_update BEFORE UPDATE ON outer_root_retention_erasure_admissions BEGIN SELECT RAISE(ABORT, 'root Task erasure admission is immutable'); END;
--> statement-breakpoint
CREATE TRIGGER outer_root_retention_terminal_immutable
BEFORE UPDATE OF terminal_at ON outer_root_retention_states
WHEN OLD.terminal_at IS NOT NULL AND NEW.terminal_at IS NOT OLD.terminal_at
BEGIN
  SELECT RAISE(ABORT, 'task retention terminal_at is immutable');
END;
--> statement-breakpoint
CREATE TRIGGER outer_root_viewer_states_revision_guard BEFORE UPDATE ON outer_root_viewer_states WHEN NEW.root_id IS NOT OLD.root_id OR NEW.viewer_principal_id IS NOT OLD.viewer_principal_id OR NEW.revision <> OLD.revision + 1 BEGIN SELECT RAISE(ABORT, 'root Task viewer state requires its exact next revision'); END;
--> statement-breakpoint
CREATE TRIGGER outer_space_current_memberships_monotonic
      BEFORE UPDATE ON outer_space_current_memberships
      WHEN NOT (
        OLD.membership_id = NEW.membership_id AND OLD.space_id = NEW.space_id AND OLD.principal_kind = NEW.principal_kind AND OLD.principal_id = NEW.principal_id
        AND NEW.revision = OLD.revision + 1
        AND NEW.fence = OLD.fence + 1
      )
      BEGIN
        SELECT RAISE(ABORT, 'space current pointer must advance monotonically');
      END;
--> statement-breakpoint
CREATE TRIGGER outer_space_current_registrations_monotonic
      BEFORE UPDATE ON outer_space_current_registrations
      WHEN NOT (
        OLD.registration_id = NEW.registration_id AND OLD.destination_space_id = NEW.destination_space_id
        AND NEW.revision = OLD.revision + 1
        AND NEW.fence = OLD.fence + 1
      )
      BEGIN
        SELECT RAISE(ABORT, 'space current pointer must advance monotonically');
      END;
--> statement-breakpoint
CREATE TRIGGER outer_space_folder_credential_bindings_delete_account_data_revision
AFTER DELETE ON outer_space_folder_credential_bindings
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_space_folder_credential_bindings_insert_account_data_revision
AFTER INSERT ON outer_space_folder_credential_bindings
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_space_folder_credential_bindings_update_account_data_revision
AFTER UPDATE ON outer_space_folder_credential_bindings
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_space_folder_restrictions_delete_account_data_revision
AFTER DELETE ON outer_space_folder_restrictions
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_space_folder_restrictions_insert_account_data_revision
AFTER INSERT ON outer_space_folder_restrictions
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_space_folder_restrictions_update_account_data_revision
AFTER UPDATE ON outer_space_folder_restrictions
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_space_folders_delete_account_data_revision
AFTER DELETE ON outer_space_folders
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_space_folders_insert_account_data_revision
AFTER INSERT ON outer_space_folders
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_space_folders_update_account_data_revision
AFTER UPDATE ON outer_space_folders
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_space_membership_no_reactivation
      BEFORE INSERT ON outer_space_membership_revisions
      WHEN NEW.status = 'active' AND EXISTS (
        SELECT 1 FROM outer_space_membership_revisions prior
        WHERE prior.membership_id = NEW.membership_id AND prior.status = 'revoked'
      )
      BEGIN
        SELECT RAISE(ABORT, 'space membership revocation is monotonic');
      END;
--> statement-breakpoint
CREATE TRIGGER outer_space_membership_revisions_immutable_delete
          BEFORE DELETE ON outer_space_membership_revisions
          WHEN NOT (EXISTS (
    SELECT 1 FROM outer_retention_jobs job
    JOIN outer_retention_participant_operations operation ON operation.job_id = job.job_id
    JOIN outer_user_spaces space ON space.id = job.space_id
    WHERE space.id = OLD.space_id
      AND space.owner_principal_kind = 'context_identity'
      AND space.owner_principal_id = job.person_id
      AND job.status = 'deleting' AND job.scope_kind = 'space' AND job.trigger = 'space_delete'
      AND json_extract(job.request_json, '$.scope.kind') = 'space'
      AND json_extract(job.request_json, '$.scope.spaceId') = space.id
      AND json_extract(job.request_json, '$.dataClass') = 'space_delete'
      AND operation.participant_id = 'core.execution-authority' AND operation.status = 'prepared'
      AND json_extract(operation.state_json, '$.schemaVersion') = 'core-retention-participant-operation.v1'
      AND json_extract(operation.state_json, '$.status') = 'prepared'
      AND json_extract(operation.state_json, '$.idempotencyKey') = operation.idempotency_key
      AND json_extract(job.request_json, '$.schemaVersion') = 'retention-job-plan.v1'
      AND json_extract(job.request_json, '$.inventoryWatermark') = job.inventory_watermark
      AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.requiredParticipants') participant WHERE json_extract(participant.value, '$.participantId') = operation.participant_id AND operation.idempotency_key = job.idempotency_key || ':' || operation.participant_id || ':' || json_extract(participant.value, '$.participantVersion'))
  ) OR EXISTS (
    SELECT 1 FROM outer_retention_jobs job
    JOIN outer_retention_participant_operations operation ON operation.job_id = job.job_id
    JOIN outer_user_spaces space ON space.owner_principal_kind = 'context_identity' AND space.owner_principal_id = job.person_id
    WHERE space.id = OLD.space_id
      AND job.status = 'deleting' AND job.scope_kind = 'user' AND job.trigger = 'user_delete'
      AND json_extract(job.request_json, '$.scope.kind') = 'user'
      AND json_extract(job.request_json, '$.scope.personId') = job.person_id
      AND json_extract(job.request_json, '$.dataClass') = 'user_delete'
      AND operation.participant_id = 'core.execution-authority' AND operation.status = 'prepared'
      AND json_extract(operation.state_json, '$.schemaVersion') = 'core-retention-participant-operation.v1'
      AND json_extract(operation.state_json, '$.status') = 'prepared'
      AND json_extract(operation.state_json, '$.idempotencyKey') = operation.idempotency_key
      AND json_extract(job.request_json, '$.schemaVersion') = 'retention-job-plan.v1'
      AND json_extract(job.request_json, '$.inventoryWatermark') = job.inventory_watermark
      AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.requiredParticipants') participant WHERE json_extract(participant.value, '$.participantId') = operation.participant_id AND operation.idempotency_key = job.idempotency_key || ':' || operation.participant_id || ':' || json_extract(participant.value, '$.participantVersion'))
  ))
          BEGIN
            SELECT RAISE(ABORT, 'space historical record is immutable');
          END;
--> statement-breakpoint
CREATE TRIGGER outer_space_membership_revisions_immutable_update
          BEFORE UPDATE ON outer_space_membership_revisions
          
          BEGIN
            SELECT RAISE(ABORT, 'space historical record is immutable');
          END;
--> statement-breakpoint
CREATE TRIGGER outer_space_mount_removals_delete_account_data_revision
AFTER DELETE ON outer_space_mount_removals
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_space_mount_removals_insert_account_data_revision
AFTER INSERT ON outer_space_mount_removals
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_space_mount_removals_update_account_data_revision
AFTER UPDATE ON outer_space_mount_removals
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_space_mounts_delete_account_data_revision
AFTER DELETE ON outer_space_mounts
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_space_mounts_insert_account_data_revision
AFTER INSERT ON outer_space_mounts
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_space_mounts_update_account_data_revision
AFTER UPDATE ON outer_space_mounts
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_space_registration_no_reactivation
      BEFORE INSERT ON outer_space_registration_revisions
      WHEN NEW.status = 'active' AND EXISTS (
        SELECT 1 FROM outer_space_registration_revisions prior
        WHERE prior.registration_id = NEW.registration_id AND prior.status = 'revoked'
      )
      BEGIN
        SELECT RAISE(ABORT, 'space registration revocation is monotonic');
      END;
--> statement-breakpoint
CREATE TRIGGER outer_space_registration_revisions_immutable_delete
          BEFORE DELETE ON outer_space_registration_revisions
          WHEN NOT (EXISTS (
    SELECT 1 FROM outer_retention_jobs job
    JOIN outer_retention_participant_operations operation ON operation.job_id = job.job_id
    JOIN outer_user_spaces space ON space.id = job.space_id
    WHERE space.id = OLD.destination_space_id
      AND space.owner_principal_kind = 'context_identity'
      AND space.owner_principal_id = job.person_id
      AND job.status = 'deleting' AND job.scope_kind = 'space' AND job.trigger = 'space_delete'
      AND json_extract(job.request_json, '$.scope.kind') = 'space'
      AND json_extract(job.request_json, '$.scope.spaceId') = space.id
      AND json_extract(job.request_json, '$.dataClass') = 'space_delete'
      AND operation.participant_id = 'core.execution-authority' AND operation.status = 'prepared'
      AND json_extract(operation.state_json, '$.schemaVersion') = 'core-retention-participant-operation.v1'
      AND json_extract(operation.state_json, '$.status') = 'prepared'
      AND json_extract(operation.state_json, '$.idempotencyKey') = operation.idempotency_key
      AND json_extract(job.request_json, '$.schemaVersion') = 'retention-job-plan.v1'
      AND json_extract(job.request_json, '$.inventoryWatermark') = job.inventory_watermark
      AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.requiredParticipants') participant WHERE json_extract(participant.value, '$.participantId') = operation.participant_id AND operation.idempotency_key = job.idempotency_key || ':' || operation.participant_id || ':' || json_extract(participant.value, '$.participantVersion'))
  ) OR EXISTS (
    SELECT 1 FROM outer_retention_jobs job
    JOIN outer_retention_participant_operations operation ON operation.job_id = job.job_id
    JOIN outer_user_spaces space ON space.owner_principal_kind = 'context_identity' AND space.owner_principal_id = job.person_id
    WHERE space.id = OLD.destination_space_id
      AND job.status = 'deleting' AND job.scope_kind = 'user' AND job.trigger = 'user_delete'
      AND json_extract(job.request_json, '$.scope.kind') = 'user'
      AND json_extract(job.request_json, '$.scope.personId') = job.person_id
      AND json_extract(job.request_json, '$.dataClass') = 'user_delete'
      AND operation.participant_id = 'core.execution-authority' AND operation.status = 'prepared'
      AND json_extract(operation.state_json, '$.schemaVersion') = 'core-retention-participant-operation.v1'
      AND json_extract(operation.state_json, '$.status') = 'prepared'
      AND json_extract(operation.state_json, '$.idempotencyKey') = operation.idempotency_key
      AND json_extract(job.request_json, '$.schemaVersion') = 'retention-job-plan.v1'
      AND json_extract(job.request_json, '$.inventoryWatermark') = job.inventory_watermark
      AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.requiredParticipants') participant WHERE json_extract(participant.value, '$.participantId') = operation.participant_id AND operation.idempotency_key = job.idempotency_key || ':' || operation.participant_id || ':' || json_extract(participant.value, '$.participantVersion'))
  ))
          BEGIN
            SELECT RAISE(ABORT, 'space historical record is immutable');
          END;
--> statement-breakpoint
CREATE TRIGGER outer_space_registration_revisions_immutable_update
          BEFORE UPDATE ON outer_space_registration_revisions
          
          BEGIN
            SELECT RAISE(ABORT, 'space historical record is immutable');
          END;
--> statement-breakpoint
CREATE TRIGGER outer_task_private_state_retirements_on_delete AFTER DELETE ON outer_tasks BEGIN INSERT OR IGNORE INTO outer_task_private_state_retirements (task_id, recorded_at) VALUES (OLD.task_id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')); END;
--> statement-breakpoint
CREATE TRIGGER outer_task_private_state_retirements_on_insert AFTER INSERT ON outer_tasks WHEN json_extract(NEW.settlement_json, '$.lifecycle') = 'terminal' BEGIN INSERT OR IGNORE INTO outer_task_private_state_retirements (task_id, recorded_at) VALUES (NEW.task_id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')); END;
--> statement-breakpoint
CREATE TRIGGER outer_task_private_state_retirements_on_settle AFTER UPDATE OF settlement_json ON outer_tasks WHEN json_extract(NEW.settlement_json, '$.lifecycle') = 'terminal' AND json_extract(OLD.settlement_json, '$.lifecycle') IS NOT 'terminal' BEGIN INSERT OR IGNORE INTO outer_task_private_state_retirements (task_id, recorded_at) VALUES (NEW.task_id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')); END;
--> statement-breakpoint
CREATE TRIGGER outer_task_trigger_sources_on_insert AFTER INSERT ON outer_tasks WHEN json_extract(NEW.definition_json, '$.triggers') IS NOT NULL BEGIN DELETE FROM outer_task_trigger_sources WHERE task_id = NEW.task_id; INSERT INTO outer_task_trigger_sources (task_id, trigger_key, source_kind, source_ref, space_id) SELECT NEW.task_id, json_extract(owned.value, '$.key'), json_extract(owned.value, '$.source.kind'), CASE json_extract(owned.value, '$.source.kind') WHEN 'schedule' THEN 'schedule' WHEN 'task_settled' THEN coalesce(json_extract(owned.value, '$.source.taskId'), '*') WHEN 'folder_changed' THEN json_extract(owned.value, '$.source.folderId') WHEN 'host' THEN json_extract(owned.value, '$.source.computerId') || ':' || json_extract(owned.value, '$.source.placeId') ELSE json_extract(owned.value, '$.source.bundle') || ':' || json_extract(owned.value, '$.source.event') END, NEW.space_id FROM json_each(NEW.definition_json, '$.triggers') AS owned WHERE json_extract(NEW.settlement_json, '$.lifecycle') IS NOT 'terminal'; END;
--> statement-breakpoint
CREATE TRIGGER outer_task_trigger_sources_on_update AFTER UPDATE OF definition_json, settlement_json ON outer_tasks WHEN (json_extract(NEW.definition_json, '$.triggers') IS NOT NULL OR json_extract(OLD.definition_json, '$.triggers') IS NOT NULL) AND (json_extract(OLD.settlement_json, '$.lifecycle') IS NOT json_extract(NEW.settlement_json, '$.lifecycle') OR json_extract(OLD.definition_json, '$.triggers') IS NOT json_extract(NEW.definition_json, '$.triggers')) BEGIN DELETE FROM outer_task_trigger_sources WHERE task_id = NEW.task_id; INSERT INTO outer_task_trigger_sources (task_id, trigger_key, source_kind, source_ref, space_id) SELECT NEW.task_id, json_extract(owned.value, '$.key'), json_extract(owned.value, '$.source.kind'), CASE json_extract(owned.value, '$.source.kind') WHEN 'schedule' THEN 'schedule' WHEN 'task_settled' THEN coalesce(json_extract(owned.value, '$.source.taskId'), '*') WHEN 'folder_changed' THEN json_extract(owned.value, '$.source.folderId') WHEN 'host' THEN json_extract(owned.value, '$.source.computerId') || ':' || json_extract(owned.value, '$.source.placeId') ELSE json_extract(owned.value, '$.source.bundle') || ':' || json_extract(owned.value, '$.source.event') END, NEW.space_id FROM json_each(NEW.definition_json, '$.triggers') AS owned WHERE json_extract(NEW.settlement_json, '$.lifecycle') IS NOT 'terminal'; END;
--> statement-breakpoint
CREATE TRIGGER outer_tasks_delete_root_retention_stale
AFTER DELETE ON outer_tasks
BEGIN
  UPDATE outer_root_retention_states SET stale = 1 WHERE root_id = OLD.root_id AND stale = 0;
END;
--> statement-breakpoint
CREATE TRIGGER outer_tasks_insert_root_retention_stale
AFTER INSERT ON outer_tasks
BEGIN
  UPDATE outer_root_retention_states SET stale = 1 WHERE root_id = NEW.root_id AND stale = 0;
END;
--> statement-breakpoint
CREATE TRIGGER outer_tasks_space_immutable BEFORE UPDATE OF space_id ON outer_tasks WHEN NEW.space_id IS NOT OLD.space_id BEGIN SELECT RAISE(ABORT, 'a root Task belongs to one fixed Space'); END;
--> statement-breakpoint
CREATE TRIGGER outer_tasks_update_root_retention_stale
AFTER UPDATE ON outer_tasks
BEGIN
  UPDATE outer_root_retention_states SET stale = 1 WHERE root_id = NEW.root_id AND stale = 0;
END;
--> statement-breakpoint
CREATE TRIGGER outer_user_spaces_delete_account_data_revision
AFTER DELETE ON outer_user_spaces
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_user_spaces_identity_immutable_update
BEFORE UPDATE OF id, owner_principal_kind, owner_principal_id ON outer_user_spaces
BEGIN
  SELECT RAISE(ABORT, 'space_identity_immutable');
END;
--> statement-breakpoint
CREATE TRIGGER outer_user_spaces_insert_account_data_revision
AFTER INSERT ON outer_user_spaces
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER outer_user_spaces_update_account_data_revision
AFTER UPDATE ON outer_user_spaces
WHEN OLD.id IS NOT NEW.id OR OLD.slug IS NOT NEW.slug OR OLD.display_name IS NOT NEW.display_name OR OLD.owner_principal_kind IS NOT NEW.owner_principal_kind OR OLD.owner_principal_id IS NOT NEW.owner_principal_id
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
