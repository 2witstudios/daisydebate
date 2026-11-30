-- Whether bots interject in a Round (BOTI-6): Start round's freeze records the
-- bot-interjections release for the charged host; every existing Round is false.
ALTER TABLE "rounds" ADD COLUMN "bot_interjections" boolean DEFAULT false NOT NULL;