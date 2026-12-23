UPDATE avatar_skins
SET
  prompt = CASE skin_id
    WHEN 'santa' THEN 'Create a tasteful full-body festive character illustration from the reference image. Preserve the general body proportions, pose, centered composition, and natural unobstructed face. Dress the character in a classic red velvet Santa suit with white trim, black belt, and subtle seasonal details. Keep the entire body visible and use a clean neutral background. Add no text, logos, face-covering props, other people, or extra characters.'
    WHEN 'elf' THEN 'Create a tasteful full-body festive character illustration from the reference image. Preserve the general body proportions, pose, centered composition, and natural unobstructed face. Dress the character in a tasteful Christmas elf outfit with green and red fabric and subtle seasonal details. Keep the entire body visible and use a clean neutral background. Add no text, logos, face-covering props, other people, or extra characters.'
  END,
  generation_version = 2,
  updated_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE skin_id IN ('santa', 'elf');
