package httpapi

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"strconv"

	"github.com/x2db736ac85h/finuance/backend/internal/httpapi/gen"
	"github.com/x2db736ac85h/finuance/backend/internal/images"
	"github.com/x2db736ac85h/finuance/backend/internal/pictures"
	"github.com/x2db736ac85h/finuance/backend/internal/platform"
)

// pictureCache makes a browser ask again every time it shows a picture (answered with 304 while
// the version is the same), so that a picture stops being served once a friendship or a
// membership has ended; "private" keeps it out of shared caches.
const pictureCache = "private, no-cache"

func pictureETag(version int64) string { return `"` + strconv.FormatInt(version, 10) + `"` }

func (a *api) pics() (*pictures.Service, error) {
	if a.pictures == nil {
		return nil, fmt.Errorf("pictures: %w", platform.ErrNotFound)
	}
	return a.pictures, nil
}

// SetMyPicture stores the user's profile picture (Phase 28). Not on a demo instance or for a demo
// user: the demo's accounts are shared by strangers.
func (a *api) SetMyPicture(ctx context.Context, req gen.SetMyPictureRequestObject) (gen.SetMyPictureResponseObject, error) {
	p, err := a.pics()
	if err != nil {
		return nil, err
	}
	id := identity(ctx)
	if a.cfg.DemoMode || id.User.IsDemo {
		return nil, fmt.Errorf("profile pictures are off in the demo: %w", platform.ErrForbidden)
	}
	data, err := io.ReadAll(io.LimitReader(req.Body, images.AvatarMaxInput+1))
	if err != nil {
		return nil, err // the body limit (413) or a broken upload
	}
	if len(data) > images.AvatarMaxInput {
		return nil, fmt.Errorf("the picture is larger than %d bytes: %w", images.AvatarMaxInput, platform.ErrPayloadTooLarge)
	}
	version, err := p.Set(ctx, id.User.ID, data)
	if err != nil {
		return nil, err
	}
	return gen.SetMyPicture200JSONResponse{UserId: id.User.ID, Version: version}, nil
}

// DeleteMyPicture removes the user's profile picture.
func (a *api) DeleteMyPicture(ctx context.Context, _ gen.DeleteMyPictureRequestObject) (gen.DeleteMyPictureResponseObject, error) {
	p, err := a.pics()
	if err != nil {
		return nil, err
	}
	if err := p.Remove(ctx, identity(ctx).User.ID); err != nil {
		return nil, err
	}
	return gen.DeleteMyPicture204Response{}, nil
}

// ListPictures says whose pictures the user may see.
func (a *api) ListPictures(ctx context.Context, _ gen.ListPicturesRequestObject) (gen.ListPicturesResponseObject, error) {
	out := gen.ListPictures200JSONResponse{Pictures: []gen.PictureRef{}}
	if a.pictures == nil {
		return out, nil
	}
	refs, err := a.pictures.Visible(ctx, identity(ctx).User.ID)
	if err != nil {
		return nil, err
	}
	for _, r := range refs {
		out.Pictures = append(out.Pictures, gen.PictureRef{UserId: r.UserID, Version: r.Version})
	}
	return out, nil
}

// GetUserPicture serves a person's picture to those who may see it; the same 404 for "has none"
// and "not yours to see".
func (a *api) GetUserPicture(ctx context.Context, req gen.GetUserPictureRequestObject) (gen.GetUserPictureResponseObject, error) {
	p, err := a.pics()
	if err != nil {
		return nil, err
	}
	pic, err := p.Get(ctx, identity(ctx).User.ID, req.Id)
	if err != nil {
		return nil, err
	}
	tag, cache := pictureETag(pic.Version), pictureCache
	if m := req.Params.IfNoneMatch; m != nil && *m == tag {
		return gen.GetUserPicture304Response{Headers: gen.GetUserPicture304ResponseHeaders{ETag: &tag, CacheControl: &cache}}, nil
	}
	return gen.GetUserPicture200ImagejpegResponse{Body: bytes.NewReader(pic.Data), ContentLength: int64(len(pic.Data)),
		Headers: gen.GetUserPicture200ResponseHeaders{ETag: &tag, CacheControl: &cache}}, nil
}

// GetSharedMemberPicture serves a member's picture to the group's active members.
func (a *api) GetSharedMemberPicture(ctx context.Context, req gen.GetSharedMemberPictureRequestObject) (gen.GetSharedMemberPictureResponseObject, error) {
	p, err := a.pics()
	if err != nil {
		return nil, err
	}
	pic, err := p.GetMember(ctx, identity(ctx).User.ID, req.Id, req.MemberId)
	if err != nil {
		return nil, err
	}
	tag, cache := pictureETag(pic.Version), pictureCache
	if m := req.Params.IfNoneMatch; m != nil && *m == tag {
		return gen.GetSharedMemberPicture304Response{Headers: gen.GetSharedMemberPicture304ResponseHeaders{ETag: &tag, CacheControl: &cache}}, nil
	}
	return gen.GetSharedMemberPicture200ImagejpegResponse{Body: bytes.NewReader(pic.Data), ContentLength: int64(len(pic.Data)),
		Headers: gen.GetSharedMemberPicture200ResponseHeaders{ETag: &tag, CacheControl: &cache}}, nil
}
