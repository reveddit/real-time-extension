// reddit.com permalink for a post (t3_ id), or for a comment (t1_ id) given
// its post's t3_ id.
export function redditItemUrl(id: string, postId?: string): string {
    const url = `https://www.reddit.com/comments/${(postId ?? id).substring(3)}`
    return postId ? `${url}/-/${id.substring(3)}?context=3` : url
}

// reveddit.com's thread of a post, or at a comment in it, given its post's t3_
// id. There one's own removed comment shows its words. The site looks an item up
// by its id alone (/info?id=) only for people with an API key. Without the
// subreddit it finds the thread by one more read.
export function revedditItemUrl(id: string, postId?: string, subreddit?: string): string {
    const thread = `https://www.reveddit.com${subreddit ? `/v/${subreddit}` : ''}/comments/${(postId ?? id).substring(3)}/`
    return postId ? `${thread}-/${id.substring(3)}/?context=3#${id}` : thread
}
