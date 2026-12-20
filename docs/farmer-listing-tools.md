# Farmer listing tools

## Buyer preview (#353)

The Add New Product form has a **Preview as a buyer** button. It shows the draft
as a marketplace card or as the detail page, at a mobile (375px) or desktop
(900px) width. The preview only reads the form values. It makes no API call, so
nothing is saved or published. **List product** still posts the form to
`POST /api/products`, so the server applies the same validation as before.
