CREATE TABLE `outer_shared_space_proof_nonces` (
	`room_public_key` text NOT NULL,
	`nonce` text NOT NULL,
	`expires_at` text NOT NULL,
	CONSTRAINT `outer_shared_space_proof_nonces_pk` PRIMARY KEY(`room_public_key`, `nonce`)
);
--> statement-breakpoint
CREATE INDEX `outer_shared_space_proof_nonces_expiry_idx` ON `outer_shared_space_proof_nonces` (`expires_at`);