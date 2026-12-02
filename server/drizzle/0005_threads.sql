CREATE TABLE "thread_messages" (
	"id" serial PRIMARY KEY NOT NULL,
	"knock_id" text NOT NULL,
	"author" text NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "knocks" ADD COLUMN "replied_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "knocks" ADD COLUMN "thread_closed_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "thread_messages_knock_idx" ON "thread_messages" USING btree ("knock_id","id");