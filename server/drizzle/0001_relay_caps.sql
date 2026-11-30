ALTER TABLE "relays" ADD COLUMN "ip" text;--> statement-breakpoint
CREATE INDEX "relays_ip_created_idx" ON "relays" USING btree ("ip","created_at");--> statement-breakpoint
CREATE INDEX "relays_created_idx" ON "relays" USING btree ("created_at");